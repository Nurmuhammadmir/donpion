import Order from "../models/Order.js";
import Subscription from "../models/Subscription.js";
import PaymeTransaction from "../models/PaymeTransaction.js";
import {
  PAYME_ERROR,
  PAYME_ACCOUNT_FIELD,
  PAYME_STATE,
  PAYME_TIMEOUT_MS,
  PAYME_CANCEL_REASON,
  paymeMessage,
  checkPaymeAuth,
  somToTiyin,
} from "../utils/payme.js";
import { sendTelegramMessage } from "../utils/telegramBot.js";
import { applyOrderPayment, reverseOrderPayment } from "../utils/cashBalance.js";
import { fiscalSettings, receiptLines } from "../utils/fiscal.js";

// Shown to the buyer on Payme's own page, in whichever of the three
// languages their app is set to.
const MSG = {
  orderNotFound: { ru: "Заказ не найден", uz: "Buyurtma topilmadi", en: "Order not found" },
  orderCancelled: { ru: "Заказ отменён", uz: "Buyurtma bekor qilingan", en: "Order cancelled" },
  notOnline: {
    ru: "Этот заказ нельзя оплатить онлайн",
    uz: "Bu buyurtmani onlayn to'lab bo'lmaydi",
    en: "This order can't be paid online",
  },
  alreadyPaid: { ru: "Заказ уже оплачен", uz: "Buyurtma allaqachon to'langan", en: "Order already paid" },
  invalidAmount: { ru: "Неверная сумма", uz: "Noto'g'ri summa", en: "Invalid amount" },
  paymentInProgress: {
    ru: "По этому заказу уже идёт оплата",
    uz: "Bu buyurtma bo'yicha to'lov allaqachon amalga oshirilmoqda",
    en: "A payment for this order is already in progress",
  },
  transactionNotFound: { ru: "Транзакция не найдена", uz: "Tranzaksiya topilmadi", en: "Transaction not found" },
  receiptNotFound: { ru: "Чек с таким id не найден", uz: "Bunday id bilan chek topilmadi", en: "Receipt not found" },
  cannotPerform: { ru: "Невозможно выполнить операцию", uz: "Amalni bajarib bo'lmaydi", en: "Unable to perform operation" },
  alreadyFulfilled: {
    ru: "Заказ уже выполнен, отмена невозможна",
    uz: "Buyurtma bajarilgan, bekor qilib bo'lmaydi",
    en: "Order already fulfilled, cannot cancel",
  },
  noPrivilege: {
    ru: "Недостаточно привилегий для выполнения метода",
    uz: "Usulni bajarish uchun huquq yetarli emas",
    en: "Insufficient privilege to perform this method",
  },
  invalidRequest: { ru: "Неверный запрос", uz: "Noto'g'ri so'rov", en: "Invalid request" },
  methodNotFound: { ru: "Метод не найден", uz: "Usul topilmadi", en: "Method not found" },
  systemError: { ru: "Системная ошибка", uz: "Tizim xatosi", en: "System error" },
};

// Same reason as click.controller.js's reply() helper: Payme calls this
// endpoint directly (Basic Auth, not a session) and requires HTTP 200 on
// every response — any other status is itself treated as a -32400 system
// error on Payme's side — so every branch replies through these two
// helpers instead of throwing to the regular errorHandler.
function reply(res, id, result) {
  const payload = { result, id };
  console.log("[payme] →", JSON.stringify(payload));
  res.json(payload);
}

function replyError(res, id, code, message, data) {
  const payload = { error: { code, message: paymeMessage(message), data }, id };
  console.log("[payme] →", JSON.stringify(payload));
  res.json(payload);
}

function isExpired(tx) {
  return Date.now() - tx.createTime > PAYME_TIMEOUT_MS;
}

// Moves a transaction out of `fromState` atomically: only the call that
// actually makes the change gets the updated doc back (null otherwise), so
// a Payme retry racing the original can't run the side effects twice.
function transition(tx, fromState, set) {
  return PaymeTransaction.findOneAndUpdate({ _id: tx._id, state: fromState }, { $set: set }, { new: true });
}

// Mirrors click.controller.js: a failed/cancelled charge marks the order
// "failed" unless something else already paid it. The customer can still
// pay again, which simply moves the order on to "paid".
function markOrderFailed(orderId) {
  return Order.updateOne({ _id: orderId, paymentStatus: { $ne: "paid" } }, { $set: { paymentStatus: "failed" } });
}

async function cancelExpired(tx) {
  const cancelled = await transition(tx, PAYME_STATE.CREATED, {
    state: PAYME_STATE.CANCELLED,
    cancelTime: Date.now(),
    reason: PAYME_CANCEL_REASON.TIMEOUT,
  });
  if (cancelled) await markOrderFailed(tx.order);
}

function notifyAdmin(text) {
  const adminChatId = process.env.ADMIN_TELEGRAM_CHAT_ID;
  if (adminChatId) sendTelegramMessage(adminChatId, text, { parseMode: "HTML" });
}

// Why this order can't take a payment right now, or null if it can.
function paymentBlocker(order) {
  if (order.paymentStatus === "paid") return MSG.alreadyPaid;
  if (order.status === "cancelled") return MSG.orderCancelled;
  if (order.paymentMethod !== "online") return MSG.notOnline;
  return null;
}

// Shared by CheckPerformTransaction and CreateTransaction: replies with the
// protocol error and returns null when this account can't be paid.
async function findPayableOrder(res, params, id) {
  const orderNumber = params?.account?.[PAYME_ACCOUNT_FIELD];
  const order = orderNumber ? await Order.findOne({ orderNumber: String(orderNumber) }) : null;
  if (!order) {
    replyError(res, id, PAYME_ERROR.ACCOUNT_NOT_FOUND, MSG.orderNotFound, PAYME_ACCOUNT_FIELD);
    return null;
  }
  const blocker = paymentBlocker(order);
  if (blocker) {
    replyError(res, id, PAYME_ERROR.ACCOUNT_BLOCKED, blocker, PAYME_ACCOUNT_FIELD);
    return null;
  }
  if (somToTiyin(order.totalAmount) !== Number(params?.amount)) {
    replyError(res, id, PAYME_ERROR.INVALID_AMOUNT, MSG.invalidAmount);
    return null;
  }
  return order;
}

// The order's open (state 1) transaction, if a live one exists. A stale one
// (past the timeout) is dead anyway, so it's closed out here and ignored.
async function liveOpenTransaction(order) {
  const open = await PaymeTransaction.findOne({ order: order._id, state: PAYME_STATE.CREATED });
  if (!open) return null;
  if (!isExpired(open)) return open;
  await cancelExpired(open);
  return null;
}

function replyInProgress(res, id) {
  replyError(res, id, PAYME_ERROR.ACCOUNT_IN_PROGRESS, MSG.paymentInProgress, PAYME_ACCOUNT_FIELD);
}

const createdResult = (tx) => ({ create_time: tx.createTime, transaction: tx._id.toString(), state: tx.state });
const performedResult = (tx) => ({ transaction: tx._id.toString(), perform_time: tx.performTime, state: tx.state });
const cancelledResult = (tx) => ({ transaction: tx._id.toString(), cancel_time: tx.cancelTime, state: tx.state });

const findTx = (params) => PaymeTransaction.findOne({ paymeId: String(params?.id ?? "") });

// The receipt lines Payme fiscalizes the payment's receipt from (see
// utils/fiscal.js); prices and discounts in tiyin, like every Payme amount.
function receiptDetail(order, settings) {
  return {
    receipt_type: 0, // sale
    items: receiptLines(order).map((line) => ({
      title: line.title,
      price: line.price,
      count: line.count,
      discount: line.discount,
      code: settings.ikpu,
      package_code: settings.packageCode,
      vat_percent: settings.vatPercent,
    })),
  };
}

async function checkPerformTransaction(res, params, id) {
  const order = await findPayableOrder(res, params, id);
  if (!order) return;
  if (await liveOpenTransaction(order)) return replyInProgress(res, id);
  const settings = fiscalSettings();
  reply(res, id, settings ? { allow: true, detail: receiptDetail(order, settings) } : { allow: true });
}

// Payme repeats CreateTransaction verbatim when our first answer never
// reached it, so a transaction we already hold echoes its original result
// for as long as it's still open.
async function replyExisting(res, id, tx) {
  if (isExpired(tx)) {
    await cancelExpired(tx);
    return replyError(res, id, PAYME_ERROR.CANNOT_PERFORM, MSG.cannotPerform);
  }
  reply(res, id, createdResult(tx));
}

async function createTransaction(res, params, id) {
  const paymeId = params?.id ? String(params.id) : "";
  if (!paymeId) return replyError(res, id, PAYME_ERROR.INVALID_REQUEST, MSG.invalidRequest);

  // A transaction we hold that's no longer open can't be created again.
  const existing = await PaymeTransaction.findOne({ paymeId });
  if (existing && existing.state !== PAYME_STATE.CREATED) {
    return replyError(res, id, PAYME_ERROR.CANNOT_PERFORM, MSG.cannotPerform);
  }

  // Account/amount next, even for an open transaction we already hold — the
  // same order Payme's own reference implementation checks in.
  const order = await findPayableOrder(res, params, id);
  if (!order) return;

  if (existing) return replyExisting(res, id, existing);

  // One open transaction per order — a live one means the order really is
  // mid-payment through another transaction.
  if (await liveOpenTransaction(order)) return replyInProgress(res, id);

  try {
    const tx = await PaymeTransaction.create({
      paymeId,
      order: order._id,
      orderNumber: order.orderNumber,
      amount: Number(params.amount),
      paymeTime: Number(params.time) || Date.now(),
      createTime: Date.now(),
    });
    reply(res, id, createdResult(tx));
  } catch (err) {
    if (err?.code !== 11000) throw err;
    // Lost a race — either against Payme's own retry of this call, or
    // against a second transaction for the same order.
    const same = await PaymeTransaction.findOne({ paymeId });
    if (same) return replyExisting(res, id, same);
    replyInProgress(res, id);
  }
}

async function performTransaction(res, params, id) {
  const tx = await findTx(params);
  if (!tx) return replyError(res, id, PAYME_ERROR.TRANSACTION_NOT_FOUND, MSG.transactionNotFound);

  if (tx.state === PAYME_STATE.PERFORMED) return reply(res, id, performedResult(tx));
  if (tx.state !== PAYME_STATE.CREATED) return replyError(res, id, PAYME_ERROR.CANNOT_PERFORM, MSG.cannotPerform);
  if (isExpired(tx)) {
    await cancelExpired(tx);
    return replyError(res, id, PAYME_ERROR.CANNOT_PERFORM, MSG.cannotPerform);
  }

  // The order changed while this transaction sat open — e.g. paid through
  // Click meanwhile, where performing now would charge the customer twice.
  const order = await Order.findById(tx.order);
  const blocker = order ? paymentBlocker(order) : MSG.orderNotFound;
  if (blocker) {
    await transition(tx, PAYME_STATE.CREATED, {
      state: PAYME_STATE.CANCELLED,
      cancelTime: Date.now(),
      reason: PAYME_CANCEL_REASON.EXECUTION_ERROR,
    });
    return replyError(res, id, PAYME_ERROR.CANNOT_PERFORM, blocker);
  }

  const performed = await transition(tx, PAYME_STATE.CREATED, { state: PAYME_STATE.PERFORMED, performTime: Date.now() });
  if (!performed) {
    const current = await PaymeTransaction.findById(tx._id);
    if (current?.state === PAYME_STATE.PERFORMED) return reply(res, id, performedResult(current));
    return replyError(res, id, PAYME_ERROR.CANNOT_PERFORM, MSG.cannotPerform);
  }

  order.paymentStatus = "paid";
  order.paidAt = new Date(performed.performTime);
  await order.save();

  // Касса/баланс — same one-shot guard as click.controller.js.
  const claimed = await Order.findOneAndUpdate(
    { _id: order._id, cashBalanceApplied: false },
    { $set: { cashBalanceApplied: true } }
  );
  if (claimed) await applyOrderPayment(order);

  // This order is the one upfront charge for a prepaid Subscription (see
  // subscriptions.controller.js) — flip it to paid/active too.
  if (order.subscriptionPaymentFor) {
    await Subscription.findByIdAndUpdate(order.subscriptionPaymentFor, { paid: true, status: "active" });
  }

  notifyAdmin(`💳 Оплата получена по заказу ${order.orderNumber} — ${order.totalAmount.toLocaleString("ru-RU")} сум (Payme)`);

  reply(res, id, performedResult(performed));
}

async function cancelTransaction(res, params, id) {
  const tx = await findTx(params);
  if (!tx) return replyError(res, id, PAYME_ERROR.TRANSACTION_NOT_FOUND, MSG.transactionNotFound);

  if (tx.state === PAYME_STATE.CANCELLED || tx.state === PAYME_STATE.CANCELLED_AFTER_PERFORM) {
    return reply(res, id, cancelledResult(tx));
  }

  const reason = Number(params?.reason) || null;

  if (tx.state === PAYME_STATE.CREATED) {
    const cancelled = await transition(tx, PAYME_STATE.CREATED, { state: PAYME_STATE.CANCELLED, cancelTime: Date.now(), reason });
    // Moved on under us (a concurrent perform/cancel) — answer for its new state.
    if (!cancelled) return cancelTransaction(res, params, id);
    await markOrderFailed(tx.order);
    return reply(res, id, cancelledResult(cancelled));
  }

  // State 2: a refund of money already taken — not once the flowers have
  // gone out (Payme's own error for exactly this case).
  const order = await Order.findById(tx.order);
  if (order?.status === "completed") {
    return replyError(res, id, PAYME_ERROR.CANNOT_CANCEL_FULFILLED, MSG.alreadyFulfilled);
  }

  const refunded = await transition(tx, PAYME_STATE.PERFORMED, {
    state: PAYME_STATE.CANCELLED_AFTER_PERFORM,
    cancelTime: Date.now(),
    reason,
  });
  if (!refunded) return cancelTransaction(res, params, id);

  if (order) {
    await Order.updateOne({ _id: order._id }, { $set: { paymentStatus: "failed" } });
    // Take the money back out of the bank balance. Clearing
    // cashBalanceApplied (instead of setting cashBalanceReversed) keeps the
    // order's Касса state right both ways: a later admin "cancelled" has
    // nothing left to reverse, and paying this order again counts again.
    const claimed = await Order.findOneAndUpdate(
      { _id: order._id, cashBalanceApplied: true, cashBalanceReversed: false },
      { $set: { cashBalanceApplied: false } }
    );
    if (claimed) await reverseOrderPayment(order, "Возврат Payme");
    notifyAdmin(`↩️ Возврат Payme по заказу ${order.orderNumber} — ${order.totalAmount.toLocaleString("ru-RU")} сум`);
  }

  reply(res, id, cancelledResult(refunded));
}

async function checkTransaction(res, params, id) {
  const tx = await findTx(params);
  if (!tx) return replyError(res, id, PAYME_ERROR.TRANSACTION_NOT_FOUND, MSG.transactionNotFound);

  reply(res, id, {
    create_time: tx.createTime,
    perform_time: tx.performTime,
    cancel_time: tx.cancelTime,
    transaction: tx._id.toString(),
    state: tx.state,
    reason: tx.reason,
  });
}

async function getStatement(res, params, id) {
  const from = Number(params?.from) || 0;
  const to = Number(params?.to) || Date.now();
  const txs = await PaymeTransaction.find({ paymeTime: { $gte: from, $lte: to } }).sort({ paymeTime: 1 });

  reply(res, id, {
    transactions: txs.map((tx) => ({
      id: tx.paymeId,
      time: tx.paymeTime,
      amount: tx.amount,
      account: { [PAYME_ACCOUNT_FIELD]: tx.orderNumber },
      create_time: tx.createTime,
      perform_time: tx.performTime,
      cancel_time: tx.cancelTime,
      transaction: tx._id.toString(),
      state: tx.state,
      reason: tx.reason,
    })),
  });
}

const RECEIPT_FIELD = { PERFORM: "performReceipt", CANCEL: "cancelReceipt" };

// Payme reports each fiscal receipt the tax office registered — the
// payment's, and a refund's separately — so the transaction keeps the
// receipt's check link for support and for showing the buyer.
async function setFiscalData(res, params, id) {
  const field = RECEIPT_FIELD[params?.type];
  const data = params?.fiscal_data;
  if (!params?.id) return replyError(res, id, PAYME_ERROR.INVALID_PARAMS, "Invalid params: id", "id");
  if (!field) return replyError(res, id, PAYME_ERROR.INVALID_PARAMS, "Invalid params: type", "type");
  if (!data || typeof data !== "object") {
    return replyError(res, id, PAYME_ERROR.INVALID_PARAMS, "Invalid params: fiscal_data", "fiscal_data");
  }

  const tx = await PaymeTransaction.findOneAndUpdate(
    { paymeId: String(params.id) },
    {
      $set: {
        [field]: {
          receiptId: data.receipt_id,
          statusCode: data.status_code,
          message: data.message,
          terminalId: data.terminal_id,
          fiscalSign: data.fiscal_sign,
          qrCodeUrl: data.qr_code_url,
          date: data.date,
        },
      },
    }
  );
  if (!tx) return replyError(res, id, PAYME_ERROR.RECEIPT_NOT_FOUND, MSG.receiptNotFound);
  reply(res, id, { success: true });
}

// POST /api/payments/payme  (single JSON-RPC endpoint, method in the body)
export const paymeHandler = async (req, res) => {
  const { method, params, id } = req.body || {};
  // ChangePassword carries the cashbox key itself — never write it to the log.
  const logged = params?.password ? { ...params, password: "***" } : params;
  console.log("[payme] ←", method, JSON.stringify(logged));

  try {
    if (!checkPaymeAuth(req)) {
      return replyError(res, id, PAYME_ERROR.INSUFFICIENT_PRIVILEGE, MSG.noPrivilege);
    }

    switch (method) {
      case "CheckPerformTransaction":
        return await checkPerformTransaction(res, params, id);
      case "CreateTransaction":
        return await createTransaction(res, params, id);
      case "PerformTransaction":
        return await performTransaction(res, params, id);
      case "CancelTransaction":
        return await cancelTransaction(res, params, id);
      case "CheckTransaction":
        return await checkTransaction(res, params, id);
      case "GetStatement":
        return await getStatement(res, params, id);
      case "SetFiscalData":
        return await setFiscalData(res, params, id);
      default:
        return replyError(res, id, PAYME_ERROR.METHOD_NOT_FOUND, MSG.methodNotFound, method);
    }
  } catch (err) {
    console.error("[payme] handler failed:", err);
    return replyError(res, id, PAYME_ERROR.SYSTEM_ERROR, MSG.systemError);
  }
};

import Order from "../models/Order.js";
import Subscription from "../models/Subscription.js";
import { buildClickSignString, CLICK_ERROR, CLICK_ERROR_NOTE } from "../utils/click.js";
import { sendTelegramMessage } from "../utils/telegramBot.js";
import { applyOrderPayment } from "../utils/cashBalance.js";
import { clickReceiptReady, submitClickReceipt } from "../utils/clickFiscal.js";

// Click calls these two endpoints directly (no session/JWT — the sign_string
// check below IS the auth) and always expects HTTP 200 with this JSON shape,
// never a 4xx/5xx, so every branch replies through this helper instead of
// throwing to the regular errorHandler.
//
// Click's integration group explicitly asks merchants to log requests/
// responses at the Prepare/Complete endpoints so payment issues can be
// diagnosed from the merchant side instead of only via Click support — the
// body has no card data (Shop API never sends a PAN/CVV to the merchant),
// just transaction ids/amounts, so logging it in full is safe.
function reply(res, extra, error, note) {
  const payload = { ...extra, error, error_note: note ?? CLICK_ERROR_NOTE[error] };
  console.log("[click] →", JSON.stringify(payload));
  res.json(payload);
}

const REQUIRED_FIELDS = ["click_trans_id", "service_id", "merchant_trans_id", "amount", "action", "sign_time", "sign_string"];

function isMalformed(body, { requirePrepareId }) {
  if (REQUIRED_FIELDS.some((field) => body[field] === undefined || body[field] === null)) return true;
  if (requirePrepareId && (body.merchant_prepare_id === undefined || body.merchant_prepare_id === null)) return true;
  return false;
}

// Plain text, not HTML: a receipt alert carries Click's own error text,
// which may hold characters Telegram's HTML mode would reject.
function notifyAdmin(text) {
  const adminChatId = process.env.ADMIN_TELEGRAM_CHAT_ID;
  if (adminChatId) sendTelegramMessage(adminChatId, text);
}

// Hands a paid order's receipt to Click (utils/clickFiscal.js), once per
// order: the claim on clickReceipt keeps a retried Complete from issuing a
// second receipt. Runs after Click already has its answer, and a failure
// only lands on the order and in the admin chat — the payment stands.
async function issueClickReceipt(order) {
  try {
    if (!clickReceiptReady()) return;
    const claimed = await Order.findOneAndUpdate(
      { _id: order._id, "clickReceipt.status": { $exists: false } },
      { $set: { clickReceipt: { status: "pending", at: new Date() } } }
    );
    if (!claimed) return;

    const result = await submitClickReceipt(order, order.clickPaydocId);
    await Order.updateOne(
      { _id: order._id },
      { $set: { clickReceipt: { status: result.ok ? "sent" : "failed", error: result.error, at: new Date() } } }
    );
    if (!result.ok) notifyAdmin(`⚠️ Click не принял чек по заказу ${order.orderNumber}: ${result.error}`);
  } catch (err) {
    console.error("[click-fiscal] receipt failed:", err);
  }
}

// POST /api/payments/click/prepare  (action=0 — Click asking "can this order be paid?")
export const clickPrepare = async (req, res) => {
  try {
    const b = req.body;
    console.log("[click] ← prepare", JSON.stringify(b));
    if (isMalformed(b, { requirePrepareId: false })) return reply(res, {}, CLICK_ERROR.BAD_REQUEST);

    const base = { click_trans_id: b.click_trans_id, merchant_trans_id: b.merchant_trans_id };

    const expectedSign = buildClickSignString({
      clickTransId: b.click_trans_id,
      serviceId: b.service_id,
      secretKey: process.env.CLICK_SECRET_KEY,
      merchantTransId: b.merchant_trans_id,
      amount: b.amount,
      action: b.action,
      signTime: b.sign_time,
    });
    if (expectedSign !== b.sign_string) return reply(res, base, CLICK_ERROR.SIGN_FAILED);
    if (String(b.action) !== "0") return reply(res, base, CLICK_ERROR.ACTION_NOT_FOUND);

    // transaction_param on the payment link is the order's human-readable
    // orderNumber (see CheckoutForm's Click redirect), not the Mongo _id.
    const order = await Order.findOne({ orderNumber: b.merchant_trans_id });
    if (!order) return reply(res, base, CLICK_ERROR.ORDER_NOT_FOUND);
    if (order.paymentStatus === "paid") return reply(res, base, CLICK_ERROR.ALREADY_PAID);
    if (Math.abs(order.totalAmount - Number(b.amount)) > 0.01) return reply(res, base, CLICK_ERROR.AMOUNT_MISMATCH);

    order.clickTransId = String(b.click_trans_id);
    await order.save();

    // merchant_prepare_id is our own reference Click hands back unchanged on
    // the later Complete call — the order's _id, so Complete can look it up
    // directly regardless of merchant_trans_id (kept human-readable above).
    reply(res, { ...base, merchant_prepare_id: order._id.toString() }, CLICK_ERROR.SUCCESS);
  } catch (err) {
    console.error("[click] prepare failed:", err);
    reply(res, {}, CLICK_ERROR.BAD_REQUEST, "Internal error");
  }
};

// POST /api/payments/click/complete  (action=1 — Click confirming the charge went through)
export const clickComplete = async (req, res) => {
  try {
    const b = req.body;
    console.log("[click] ← complete", JSON.stringify(b));
    if (isMalformed(b, { requirePrepareId: true })) return reply(res, {}, CLICK_ERROR.BAD_REQUEST);

    const base = {
      click_trans_id: b.click_trans_id,
      merchant_trans_id: b.merchant_trans_id,
      merchant_confirm_id: b.merchant_prepare_id,
    };

    const expectedSign = buildClickSignString({
      clickTransId: b.click_trans_id,
      serviceId: b.service_id,
      secretKey: process.env.CLICK_SECRET_KEY,
      merchantTransId: b.merchant_trans_id,
      merchantPrepareId: b.merchant_prepare_id,
      amount: b.amount,
      action: b.action,
      signTime: b.sign_time,
    });
    if (expectedSign !== b.sign_string) return reply(res, base, CLICK_ERROR.SIGN_FAILED);
    if (String(b.action) !== "1") return reply(res, base, CLICK_ERROR.ACTION_NOT_FOUND);

    const order = await Order.findById(b.merchant_prepare_id).catch(() => null);
    if (!order) return reply(res, base, CLICK_ERROR.TRANSACTION_NOT_FOUND);

    // Click reports a failed/cancelled charge (declined card, user backed
    // out, etc.) via a negative `error` on the Complete call itself, not
    // just a bad signature — record it and acknowledge, don't mark it paid.
    if (Number(b.error) < 0) {
      if (order.paymentStatus !== "paid") {
        order.paymentStatus = "failed";
        await order.save();
      }
      return reply(res, base, CLICK_ERROR.TRANSACTION_CANCELLED);
    }

    if (order.paymentStatus === "paid") return reply(res, base, CLICK_ERROR.ALREADY_PAID);
    if (Math.abs(order.totalAmount - Number(b.amount)) > 0.01) return reply(res, base, CLICK_ERROR.AMOUNT_MISMATCH);

    order.paymentStatus = "paid";
    order.paidAt = new Date();
    order.clickPaydocId = String(b.click_paydoc_id ?? "");
    await order.save();

    // Касса/баланс — guarded the same way as the ALREADY_PAID check above,
    // plus its own one-shot flag in case two Complete calls ever race.
    const claimed = await Order.findOneAndUpdate(
      { _id: order._id, cashBalanceApplied: false },
      { $set: { cashBalanceApplied: true } }
    );
    if (claimed) await applyOrderPayment(order);

    // This order is the one upfront charge for a prepaid Subscription
    // (see subscriptions.controller.js) — flip it to paid/active too.
    if (order.subscriptionPaymentFor) {
      await Subscription.findByIdAndUpdate(order.subscriptionPaymentFor, { paid: true, status: "active" });
    }

    notifyAdmin(`💳 Оплата получена по заказу ${order.orderNumber} — ${order.totalAmount.toLocaleString("ru-RU")} сум`);

    reply(res, base, CLICK_ERROR.SUCCESS);
    await issueClickReceipt(order);
  } catch (err) {
    console.error("[click] complete failed:", err);
    reply(res, {}, CLICK_ERROR.BAD_REQUEST, "Internal error");
  }
};

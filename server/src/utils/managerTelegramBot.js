// @donpionmanagerbot — a third bot/token, separate from the customer bot
// (telegramBot.js) and @donpionadminbot (adminTelegramBot.js). Pushes new
// leads and online orders to every linked manager chat, answers a few
// read-only commands, and lets a manager claim a lead with «Беру» (the
// race itself is settled in leadClaims.js). Anyone can find and /start a
// public bot, so every command and button first checks the chat is linked
// to an active Manager.
//
// It is also the shop's Telegram Business bot: connected to the shop's own
// Telegram account (Telegram's Settings → Telegram Business → Chatbots), it
// receives the customers' chats with that account — stored and shared by
// telegramBusiness.js — and sends the managers' answers from the panel on
// that account's behalf.
import crypto from "crypto";
import Manager from "../models/Manager.js";
import Lead from "../models/Lead.js";
import Order from "../models/Order.js";
import TelegramBusinessConnection from "../models/TelegramBusinessConnection.js";
import TelegramConversation from "../models/TelegramConversation.js";
import { escapeHtml } from "./escapeHtml.js";
import { claimLead, FREE_LEAD_FILTER, maskPhone } from "./leadClaims.js";
import {
  claimConversation,
  customerName,
  recordBusinessDeletion,
  recordBusinessEdit,
  recordBusinessMessage,
  recordConnection,
  takeFreeAlertSlot,
  takeOwnerPingSlot,
} from "./telegramBusiness.js";
import { notifyOwner } from "./adminTelegramBot.js";

const token = process.env.MANAGER_BOT_TOKEN;
const API_BASE = token ? `https://api.telegram.org/bot${token}` : null;

// Telegram accepts only https:// for web_app buttons — locally MANAGER_URL
// is http://localhost, so the panel buttons are simply left off there.
const MANAGER_URL = (process.env.MANAGER_URL || "").replace(/\/+$/, "");
const MINI_APP_ENABLED = MANAGER_URL.startsWith("https://");

const LINK_TOKEN_TTL_MS = 15 * 60 * 1000;
const INIT_DATA_MAX_AGE_S = 24 * 60 * 60;
const LIST_LIMIT = 5;

const BUTTON_LEADS = "📥 Новые заявки";
const BUTTON_ORDERS = "🛍 Новые заказы";
const BUTTON_HELP = "❓ Помощь";

// callback_data of the «Беру» buttons: "claim:<leadId>" for a lead,
// "chat:<conversationId>" for a Telegram chat (both well under 64 bytes).
const CLAIM_PREFIX = "claim:";
const CHAT_PREFIX = "chat:";

const PROFILE = {
  name: "DonPion · Менеджер",
  shortDescription: "🌸 Рабочий бот менеджеров DonPion: заявки, заказы и склад — всегда под рукой.",
  description: [
    "🌸 DonPion · Менеджер",
    "",
    "Рабочий бот менеджеров цветочного бутика DonPion.",
    "",
    "📥 Мгновенно присылает новые заявки с сайта и из Instagram",
    "🙋 Кто первым нажал «Беру» — тот и ведёт клиента",
    "💬 Переписка с клиентами в Telegram магазина — прямо из панели",
    "🛍 Сообщает о новых онлайн-заказах",
    "📦 Открывает склад и продажи прямо в Telegram",
    "",
    "Запустите бота и войдите в панель — уведомления подключатся автоматически.",
  ].join("\n"),
  commands: [
    { command: "start", description: "Главное меню" },
    { command: "leads", description: "Новые заявки" },
    { command: "orders", description: "Новые заказы" },
    { command: "help", description: "Что умеет бот" },
    { command: "stop", description: "Отключить уведомления" },
  ],
};

const WELCOME_TEXT = [
  "🌸 <b>Добро пожаловать в DonPion · Менеджер</b>",
  "",
  "Это рабочий бот менеджеров магазина. Сюда приходят:",
  "📥 новые заявки с сайта и из Instagram",
  "🛍 новые онлайн-заказы",
  "",
  "Чтобы подключиться, откройте панель и войдите в аккаунт менеджера — бот привяжется сам.",
].join("\n");

const NOT_LINKED_TEXT = [
  "🔐 <b>Этот бот — только для менеджеров DonPion</b>",
  "",
  "Откройте панель и войдите в свой аккаунт — Telegram подключится автоматически.",
].join("\n");

const HELP_TEXT = [
  "ℹ️ <b>Что умеет бот</b>",
  "",
  "📥 /leads — новые заявки с сайта и из Instagram",
  "🛍 /orders — новые онлайн-заказы",
  "🔕 /stop — отключить уведомления на этом телефоне",
  "",
  "Новые заявки и заказы бот присылает сам, как только они появляются.",
  "🙋 Под заявкой — кнопка «Беру»: кто нажал первым, тот и ведёт клиента, ему откроется телефон.",
  "💬 Когда клиент пишет в Telegram магазина, сюда приходит уведомление: «Беру» или первый ответ в панели закрепляет чат за вами.",
  "Склад, продажи и обработка заявок — в панели: кнопка «Панель» слева от поля ввода.",
].join("\n");

const MENU_KEYBOARD = {
  keyboard: [[{ text: BUTTON_LEADS }, { text: BUTTON_ORDERS }], [{ text: BUTTON_HELP }]],
  resize_keyboard: true,
  is_persistent: true,
};

let offset = 0;
let botUsername = null;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Same transient "fetch failed" retry as adminTelegramBot.js's sendMessage —
// otherwise a one-shot alert is simply lost.
async function call(method, payload = {}, attempt = 1) {
  if (!API_BASE) return null;
  try {
    const res = await fetch(`${API_BASE}/${method}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const data = await res.json();
    if (!data.ok) {
      console.error(`Manager bot ${method} failed:`, data.description);
      return null;
    }
    return data.result;
  } catch (err) {
    if (attempt < 3) {
      await sleep(attempt * 1000);
      return call(method, payload, attempt + 1);
    }
    console.error(`Manager bot ${method} error after retries:`, err.message);
    return null;
  }
}

// Like call(), but keeps Telegram's own error — a manager answering a
// customer needs to see WHY it didn't go, not a silent nothing.
// → { ok: true, result } | { ok: false, description }
async function callStrict(method, payload, attempt = 1) {
  if (!API_BASE) return { ok: false, description: "MANAGER_BOT_TOKEN is not set" };
  try {
    const res = await fetch(`${API_BASE}/${method}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const data = await res.json();
    if (!data.ok) console.error(`Manager bot ${method} failed:`, data.description);
    return data.ok ? { ok: true, result: data.result } : { ok: false, description: data.description || "" };
  } catch (err) {
    if (attempt < 3) {
      await sleep(attempt * 1000);
      return callStrict(method, payload, attempt + 1);
    }
    console.error(`Manager bot ${method} error after retries:`, err.message);
    return { ok: false, description: err.message };
  }
}

function send(chatId, html, replyMarkup) {
  return call("sendMessage", {
    chat_id: chatId,
    text: html,
    parse_mode: "HTML",
    link_preview_options: { is_disabled: true },
    ...(replyMarkup ? { reply_markup: replyMarkup } : {}),
  });
}

function panelKeyboard(text) {
  if (!MINI_APP_ENABLED) return undefined;
  return { inline_keyboard: [[{ text, web_app: { url: MANAGER_URL } }]] };
}

function formatWhen(date) {
  return new Date(date).toLocaleString("ru-RU", {
    timeZone: "Asia/Tashkent",
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function formatSum(amount) {
  return `${Number(amount || 0).toLocaleString("ru-RU")} сум`;
}

function preview(text, max = 140) {
  const flat = String(text || "").replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

// Pickup orders belong to their branch; online delivery orders have no
// branch at all (see Order.branch), so every manager sees those.
function visibleOrdersFilter(branch) {
  return { status: "new", branch: { $in: [branch, null] } };
}

function linkedManagerByChat(chatId) {
  return Manager.findOne({ "telegramChats.chatId": String(chatId), isActive: { $ne: false } });
}

// Returns false when this chat was already linked to this same manager, so
// the Mini App's on-every-open auto-link doesn't re-send the greeting.
export async function linkManagerChat(managerId, { id, username }) {
  const chatId = String(id);
  await Manager.updateMany(
    { _id: { $ne: managerId }, "telegramChats.chatId": chatId },
    { $pull: { telegramChats: { chatId } } }
  );
  const result = await Manager.updateOne(
    { _id: managerId, "telegramChats.chatId": { $ne: chatId } },
    {
      $push: { telegramChats: { chatId, username: username || "", linkedAt: new Date() } },
      $set: { telegramLinkToken: null, telegramLinkTokenExpires: null },
    }
  );
  if (result.modifiedCount === 0) return false;

  const manager = await Manager.findById(managerId).select("name");
  await send(
    chatId,
    [
      `✅ <b>Готово, ${escapeHtml(manager?.name || "коллега")}!</b>`,
      "",
      "Telegram подключён — новые заявки и заказы будут приходить сюда.",
      "",
      "Кнопки внизу покажут, что ждёт ответа прямо сейчас 👇",
    ].join("\n"),
    MENU_KEYBOARD
  );
  return true;
}

export async function createLinkUrl(managerId) {
  if (!API_BASE) return null;
  if (!botUsername) botUsername = (await call("getMe"))?.username || null;
  if (!botUsername) return null;

  const linkToken = crypto.randomBytes(16).toString("hex");
  await Manager.findByIdAndUpdate(managerId, {
    telegramLinkToken: linkToken,
    telegramLinkTokenExpires: new Date(Date.now() + LINK_TOKEN_TTL_MS),
  });
  return `https://t.me/${botUsername}?start=${linkToken}`;
}

// https://core.telegram.org/bots/webapps#validating-data-received-via-the-mini-app
// Returns the Telegram user the Mini App runs for, or null if initData
// isn't genuinely signed with this bot's token (or is stale).
export function verifyInitData(initData) {
  if (!token || typeof initData !== "string" || !initData) return null;

  const params = new URLSearchParams(initData);
  const hash = params.get("hash");
  if (!hash) return null;
  params.delete("hash");

  const dataCheckString = [...params.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([key, value]) => `${key}=${value}`)
    .join("\n");
  const secretKey = crypto.createHmac("sha256", "WebAppData").update(token).digest();
  const expected = crypto.createHmac("sha256", secretKey).update(dataCheckString).digest();
  const given = Buffer.from(hash, "hex");
  if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) return null;

  const authDate = Number(params.get("auth_date"));
  if (!authDate || Date.now() / 1000 - authDate > INIT_DATA_MAX_AGE_S) return null;

  try {
    const user = JSON.parse(params.get("user") || "null");
    return user?.id ? user : null;
  } catch {
    return null;
  }
}

// → [{ chatId, messageId }] for every message that actually went out.
async function broadcast(managerFilter, html, replyMarkup) {
  const managers = await Manager.find({
    isActive: { $ne: false },
    "telegramChats.0": { $exists: true },
    ...managerFilter,
  }).select("telegramChats");
  const chatIds = [...new Set(managers.flatMap((m) => m.telegramChats.map((c) => c.chatId)))];
  const sent = await Promise.all(chatIds.map(async (chatId) => ({ chatId, message: await send(chatId, html, replyMarkup) })));
  return sent.filter((s) => s.message?.message_id).map((s) => ({ chatId: s.chatId, messageId: s.message.message_id }));
}

function leadWho(lead) {
  if (lead.channel === "instagram") return lead.instagramUsername ? `@${lead.instagramUsername}` : "Instagram";
  return lead.name || "Без имени";
}

// The one renderer for a lead alert: the first send and every later edit
// (claimed, released) rebuild the text from the lead, so they can't drift.
// The phone stays masked except in copies going to whoever owns the lead.
function leadAlertLines(lead, { revealPhone = false, header } = {}) {
  const lines = [
    header || (lead.channel === "instagram" ? "📸 <b>Новое сообщение в Instagram</b>" : "📥 <b>Новая заявка с сайта</b>"),
    "",
  ];
  if (lead.instagramUsername) lines.push(`👤 @${escapeHtml(lead.instagramUsername)}`);
  else if (lead.name) lines.push(`👤 ${escapeHtml(lead.name)}`);
  if (lead.phone) lines.push(`📞 ${escapeHtml(revealPhone ? lead.phone : maskPhone(lead.phone))}`);
  if (lead.message) lines.push(`💬 ${escapeHtml(lead.message)}`);
  return lines;
}

// Always an explicit keyboard, even an empty one — editMessageText without
// reply_markup would leave a stale «Беру» button on a lead that's taken.
function leadKeyboard(lead, { claimable }) {
  const rows = [];
  if (claimable) rows.push([{ text: "🙋 Беру", callback_data: `${CLAIM_PREFIX}${lead._id}` }]);
  if (MINI_APP_ENABLED) rows.push([{ text: "📥 Открыть заявки", web_app: { url: MANAGER_URL } }]);
  return { inline_keyboard: rows };
}

function formatReaction(ms) {
  const minutes = Math.round(Math.max(0, ms) / 60000);
  if (minutes < 1) return "меньше минуты";
  if (minutes < 60) return `${minutes} мин`;
  return `${Math.floor(minutes / 60)} ч ${minutes % 60} мин`;
}

function editAlert({ chatId, messageId }, lines, replyMarkup) {
  return call("editMessageText", {
    chat_id: chatId,
    message_id: messageId,
    text: lines.join("\n"),
    parse_mode: "HTML",
    link_preview_options: { is_disabled: true },
    reply_markup: replyMarkup,
  });
}

// Fire-and-forget from controllers — never awaited, a slow or failed
// Telegram call must not hold up or fail the request that created the lead.
// Every sent copy is remembered on the lead so a claim can edit them all.
export function notifyManagersNewLead(lead, { reopened = false } = {}) {
  if (!API_BASE) return;
  const lines = leadAlertLines(lead, { header: reopened ? "🔁 <b>Заявка снова свободна</b>" : undefined });
  lines.push("", "🙋 Кто первым нажмёт «Беру» — тот и ведёт клиента, ему откроется телефон.");

  broadcast({}, lines.join("\n"), leadKeyboard(lead, { claimable: true }))
    .then((alerts) => alerts.length && Lead.updateOne({ _id: lead._id }, { $push: { telegramAlerts: { $each: alerts } } }))
    .catch((err) => console.error("Manager bot lead notification error:", err.message));
}

// After a claim (from the panel or from Telegram): the owner's copies get
// the full phone, everyone else's say who took it, nobody keeps «Беру».
export async function announceLeadClaimed(lead) {
  if (!API_BASE || !lead.telegramAlerts?.length) return;
  try {
    const owner = await Manager.findById(lead.assignedTo).select("telegramChats");
    const ownerChats = new Set((owner?.telegramChats || []).map((c) => String(c.chatId)));
    const took = formatReaction(new Date(lead.assignedAt) - new Date(lead.createdAt));
    const keyboard = leadKeyboard(lead, { claimable: false });
    await Promise.all(
      lead.telegramAlerts.map((alert) => {
        const mine = ownerChats.has(String(alert.chatId));
        const lines = leadAlertLines(lead, { revealPhone: mine });
        lines.push(
          "",
          mine
            ? `✅ <b>Заявка ваша</b> — свяжитесь с клиентом. Взяли за ${took}.`
            : `🙋 Взял(а): <b>${escapeHtml(lead.assignedName)}</b> · за ${took}`
        );
        return editAlert(alert, lines, keyboard);
      })
    );
  } catch (err) {
    console.error("Manager bot claim announce error:", err.message);
  }
}

// A lead back in the pool: its old alerts say so (without buttons), and a
// fresh alert goes to everyone — an edit alone doesn't ping anybody.
export async function announceLeadReleased(lead, note) {
  if (!API_BASE) return;
  try {
    const keyboard = { inline_keyboard: [] };
    await Promise.all(
      (lead.telegramAlerts || []).map((alert) => editAlert(alert, [...leadAlertLines(lead), "", `↩️ ${escapeHtml(note)}`], keyboard))
    );
    await Lead.updateOne({ _id: lead._id }, { $set: { telegramAlerts: [] } });
    notifyManagersNewLead(lead, { reopened: true });
  } catch (err) {
    console.error("Manager bot release announce error:", err.message);
  }
}

// An admin's password reset unlinks the account's phones — tell them why
// the alerts stopped instead of going silent.
export function notifyChatsUnlinked(chatIds) {
  if (!API_BASE) return;
  for (const chatId of chatIds) {
    send(
      chatId,
      "🔐 <b>Пароль от панели изменён</b>\n\nУведомления на этом телефоне отключены. Войдите в панель с новым паролем — бот подключится снова.",
      panelKeyboard("🔐 Войти в панель")
    );
  }
}

// ---- Telegram Business: the shop account's chats with customers --------

function conversationWho(conversation) {
  const name = customerName(conversation);
  return conversation.username ? `${name} (@${conversation.username})` : name;
}

function conversationAlertLines(conversation, header) {
  const lines = [header, "", `👤 ${escapeHtml(conversationWho(conversation))}`];
  if (conversation.lastMessageText) lines.push(`💬 «${escapeHtml(preview(conversation.lastMessageText, 300))}»`);
  return lines;
}

// Explicit (possibly empty) keyboard — see leadKeyboard().
function conversationKeyboard(conversation, { claimable, open }) {
  const row = [];
  if (claimable) row.push({ text: "🙋 Беру", callback_data: `${CHAT_PREFIX}${conversation._id}` });
  if (open && MINI_APP_ENABLED) row.push({ text: "💬 Открыть чат", web_app: { url: `${MANAGER_URL}/chats/${conversation._id}` } });
  return { inline_keyboard: row.length ? [row] : [] };
}

const forSend = (keyboard) => (keyboard.inline_keyboard.length ? keyboard : undefined);

async function alertFreeConversation(conversation, header) {
  const lines = conversationAlertLines(conversation, header);
  lines.push("", "🙋 Кто первым нажмёт «Беру» или ответит в панели — тот и ведёт переписку.");
  const alerts = await broadcast({}, lines.join("\n"), forSend(conversationKeyboard(conversation, { claimable: true, open: true })));
  if (alerts.length) {
    await TelegramConversation.updateOne({ _id: conversation._id }, { $push: { telegramAlerts: { $each: alerts, $slice: -60 } } });
  }
}

// A taken chat pings only its manager (on every phone they linked).
async function pingConversationOwner(conversation) {
  const owner = await Manager.findOne({ _id: conversation.assignedTo, isActive: { $ne: false } }).select("telegramChats");
  const html = [
    `💬 <b>${escapeHtml(conversationWho(conversation))}</b> пишет вам в Telegram`,
    "",
    `«${escapeHtml(preview(conversation.lastMessageText, 300))}»`,
  ].join("\n");
  const keyboard = forSend(conversationKeyboard(conversation, { claimable: false, open: true }));
  await Promise.all((owner?.telegramChats || []).map((c) => send(c.chatId, html, keyboard)));
}

async function handleBusinessMessage(msg) {
  const recorded = await recordBusinessMessage(msg);
  if (!recorded?.created || !recorded.incoming) return;
  const { conversation, newConversation } = recorded;
  if (!conversation.assignedTo) {
    if (await takeFreeAlertSlot(conversation._id)) {
      await alertFreeConversation(conversation, newConversation ? "💬 <b>Новый чат в Telegram</b>" : "💬 <b>Клиент пишет в Telegram</b>");
    }
  } else if (await takeOwnerPingSlot(conversation._id, conversation.assignedTo)) {
    await pingConversationOwner(conversation);
  }
}

// Same idea as announceLeadClaimed(): the owner's copies keep the «Открыть
// чат» button, everyone else's just say who took it.
export async function announceConversationClaimed(conversation) {
  if (!API_BASE || !conversation.telegramAlerts?.length) return;
  try {
    const owner = await Manager.findById(conversation.assignedTo).select("telegramChats");
    const ownerChats = new Set((owner?.telegramChats || []).map((c) => String(c.chatId)));
    const ownerKeyboard = conversationKeyboard(conversation, { claimable: false, open: true });
    await Promise.all(
      conversation.telegramAlerts.map((alert) => {
        const mine = ownerChats.has(String(alert.chatId));
        const lines = conversationAlertLines(conversation, "💬 <b>Чат в Telegram</b>");
        lines.push("", mine ? "✅ <b>Чат ваш</b> — ответьте клиенту в панели." : `🙋 Взял(а): <b>${escapeHtml(conversation.assignedName)}</b>`);
        return editAlert(alert, lines, mine ? ownerKeyboard : { inline_keyboard: [] });
      })
    );
  } catch (err) {
    console.error("Manager bot chat claim announce error:", err.message);
  }
}

export async function announceConversationReleased(conversation, note) {
  if (!API_BASE) return;
  try {
    await Promise.all(
      (conversation.telegramAlerts || []).map((alert) =>
        editAlert(alert, [...conversationAlertLines(conversation, "💬 <b>Чат в Telegram</b>"), "", `↩️ ${escapeHtml(note)}`], {
          inline_keyboard: [],
        })
      )
    );
    // The fresh alert below counts as this period's — a customer message
    // right after shouldn't trigger a second one.
    await TelegramConversation.updateOne({ _id: conversation._id }, { $set: { telegramAlerts: [], alertedAt: new Date() } });
    await alertFreeConversation(conversation, "🔁 <b>Чат снова свободен</b>");
  } catch (err) {
    console.error("Manager bot chat release announce error:", err.message);
  }
}

function connectionWho(connection) {
  return connection.username ? `${connection.name || "аккаунт"} (@${connection.username})` : connection.name || "аккаунт";
}

const CONNECTED_TEXT = [
  "✅ <b>Telegram магазина подключён к DonPion</b>",
  "",
  "Сообщения клиентов теперь видят менеджеры в панели, а их ответы уходят от имени этого аккаунта.",
].join("\n");

function rightsWarning(connection) {
  return connection.canReply
    ? ""
    : "\n\n⚠️ Боту не разрешено отвечать — менеджеры смогут только читать. Включите ответы: Настройки → Telegram для бизнеса → Чат-боты.";
}

async function handleBusinessConnection(bc) {
  const recorded = await recordConnection(bc);
  if (!recorded) return;
  const { connection, created, before } = recorded;
  const who = connectionWho(connection);

  if (created) {
    if (connection.status === "approved") {
      if (connection.userChatId) await send(connection.userChatId, CONNECTED_TEXT + rightsWarning(connection));
    } else if (connection.status === "pending") {
      if (connection.userChatId) {
        await send(
          connection.userChatId,
          "⏳ <b>Подключение получено</b>\n\nАдминистратор DonPion должен подтвердить его в панели — до этого сообщения клиентов в панель не попадают."
        );
      }
      notifyOwner(
        `🔌 Telegram-аккаунт ${who} подключил бота менеджеров для чатов с клиентами.\n\nЕсли это аккаунт магазина — подтвердите в админке: Менеджеры → Telegram магазина. Если нет — отклоните.`
      );
    }
    return;
  }

  if (connection.status !== "approved") return;
  if (before.isEnabled && !connection.isEnabled) {
    notifyOwner(`⚠️ Telegram-аккаунт ${who} отключил бота менеджеров — новые сообщения клиентов в панель больше не приходят.`);
  } else if (before.canReply && !connection.canReply) {
    notifyOwner(`⚠️ Боту менеджеров запретили отвечать от имени ${who} — ответить клиенту из панели больше нельзя.`);
  }
}

// After an admin approves/rejects in the panel — tell the account itself.
export function announceConnectionDecision(connection) {
  if (!API_BASE || !connection.userChatId) return;
  send(
    connection.userChatId,
    connection.status === "approved"
      ? CONNECTED_TEXT + rightsWarning(connection)
      : "⛔ <b>Подключение не подтверждено</b>\n\nАдминистратор DonPion отклонил его — сообщения этого аккаунта в панель не попадают. Бота можно убрать: Настройки → Telegram для бизнеса → Чат-боты."
  );
}

// Managers' answers — plain text, never parse_mode: whatever they typed is
// sent exactly as typed.
export function sendBusinessText(connectionId, chatId, text) {
  return callStrict("sendMessage", { business_connection_id: connectionId, chat_id: Number(chatId), text });
}

export function sendBusinessPhoto(connectionId, chatId, photoUrl, caption) {
  return callStrict("sendPhoto", { business_connection_id: connectionId, chat_id: Number(chatId), photo: photoUrl, caption });
}

// The customer sees "read" once the manager handling the chat opens it.
export function markBusinessRead(connectionId, chatId, messageId) {
  return call("readBusinessMessage", { business_connection_id: connectionId, chat_id: Number(chatId), message_id: messageId });
}

// A customer's photo/voice/file, fetched server-side so the bot token never
// reaches a browser. → { body: web ReadableStream, contentType, filePath } | null
export async function fetchTelegramFile(fileId) {
  if (!API_BASE || !fileId) return null;
  const file = await call("getFile", { file_id: fileId });
  if (!file?.file_path) return null;
  try {
    const res = await fetch(`https://api.telegram.org/file/bot${token}/${file.file_path}`);
    if (!res.ok || !res.body) return null;
    return { body: res.body, contentType: res.headers.get("content-type") || "", filePath: file.file_path };
  } catch (err) {
    console.error("Manager bot file download error:", err.message);
    return null;
  }
}

// For the admin's setup card: Business Mode is a @BotFather toggle that
// getMe reports as can_connect_to_business.
export async function getBotBusinessInfo() {
  const me = await call("getMe");
  if (!me) return null;
  if (me.username) botUsername = me.username;
  return { username: me.username || "", canConnectToBusiness: Boolean(me.can_connect_to_business) };
}

// alertHtml is the same already-escaped text the admin chat gets
// (orders.controller.js's buildOrderAlertText).
export function notifyManagersNewOrder(order, alertHtml) {
  if (!API_BASE) return;
  broadcast(order.branch ? { branch: order.branch } : {}, alertHtml, panelKeyboard("🛍 Открыть в панели")).catch((err) =>
    console.error("Manager bot order notification error:", err.message)
  );
}

async function replyLeads(chatId) {
  const manager = await linkedManagerByChat(chatId);
  if (!manager) return send(chatId, NOT_LINKED_TEXT, panelKeyboard("🔐 Войти в панель"));

  const [leads, total] = await Promise.all([
    Lead.find(FREE_LEAD_FILTER).sort({ createdAt: -1 }).limit(LIST_LIMIT),
    Lead.countDocuments(FREE_LEAD_FILTER),
  ]);
  if (!total) return send(chatId, "✨ Свободных заявок нет — все разобраны.", panelKeyboard("📥 Открыть заявки"));

  const lines = [`📥 <b>Новые заявки: ${total}</b>`, ""];
  leads.forEach((lead, i) => {
    const head = [leadWho(lead), lead.phone && maskPhone(lead.phone)].filter(Boolean).map(escapeHtml).join(" · ");
    lines.push(`${i + 1}. ${lead.channel === "instagram" ? "📸" : "💬"} <b>${head}</b> — ${formatWhen(lead.createdAt)}`);
    if (lead.message) lines.push(`      <i>«${escapeHtml(preview(lead.message))}»</i>`);
  });
  if (total > leads.length) lines.push("", `…и ещё ${total - leads.length} в панели`);
  lines.push("", "Нажмите 🙋 с номером, чтобы взять заявку.");

  return send(chatId, lines.join("\n"), {
    inline_keyboard: [
      leads.map((lead, i) => ({ text: `🙋 ${i + 1}`, callback_data: `${CLAIM_PREFIX}${lead._id}` })),
      ...(MINI_APP_ENABLED ? [[{ text: "📥 Открыть все заявки", web_app: { url: MANAGER_URL } }]] : []),
    ],
  });
}

async function replyOrders(chatId) {
  const manager = await linkedManagerByChat(chatId);
  if (!manager) return send(chatId, NOT_LINKED_TEXT, panelKeyboard("🔐 Войти в панель"));

  const filter = visibleOrdersFilter(manager.branch);
  const [orders, total] = await Promise.all([
    Order.find(filter).sort({ createdAt: -1 }).limit(LIST_LIMIT),
    Order.countDocuments(filter),
  ]);
  if (!total) return send(chatId, "✨ Новых заказов нет.");

  const lines = [`🛍 <b>Новые заказы: ${total}</b>`, ""];
  orders.forEach((order, i) => {
    lines.push(`${i + 1}. <b>${escapeHtml(order.orderNumber)}</b> · ${escapeHtml(order.customer?.name || "")} · ${formatSum(order.totalAmount)}`);
    const how = order.fulfillmentMethod === "pickup" ? "🏬 Самовывоз" : "🚚 Доставка";
    const when = [order.deliveryDate, order.deliveryTime].filter(Boolean).join(", ");
    lines.push(`      ${how}${when ? ` — ${escapeHtml(when)}` : ""}`);
  });
  if (total > orders.length) lines.push("", `…и ещё ${total - orders.length} в панели`);

  return send(chatId, lines.join("\n"), panelKeyboard("🛍 Открыть в панели"));
}

async function handleStart(msg, payload) {
  const chatId = msg.chat.id;

  if (payload) {
    const manager = await Manager.findOne({
      telegramLinkToken: payload,
      telegramLinkTokenExpires: { $gt: new Date() },
      isActive: { $ne: false },
    }).select("_id");
    if (!manager) {
      return send(
        chatId,
        "⚠️ Ссылка устарела или уже использована.\n\nОткройте панель и нажмите «Подключить Telegram» ещё раз.",
        panelKeyboard("Открыть панель")
      );
    }
    const linked = await linkManagerChat(manager._id, msg.chat);
    if (!linked) return send(chatId, "✅ Этот Telegram уже подключён — уведомления приходят сюда.", MENU_KEYBOARD);
    return;
  }

  const manager = await linkedManagerByChat(chatId);
  if (!manager) return send(chatId, WELCOME_TEXT, panelKeyboard("🔐 Войти в панель"));

  const [freeLeads, myLeads, orders, chatsConnected, waitingChats] = await Promise.all([
    Lead.countDocuments(FREE_LEAD_FILTER),
    Lead.countDocuments({ assignedTo: manager._id, status: "contacted" }),
    Order.countDocuments(visibleOrdersFilter(manager.branch)),
    TelegramBusinessConnection.exists({ status: "approved", isEnabled: true }),
    // Customers waiting for an answer in a chat that's free or mine.
    TelegramConversation.countDocuments({ waitingCount: { $gt: 0 }, assignedTo: { $in: [null, manager._id] } }),
  ]);
  return send(
    chatId,
    [
      `🌸 <b>С возвращением, ${escapeHtml(manager.name)}!</b>`,
      "",
      "Сейчас ждут ответа:",
      `📥 Свободные заявки — <b>${freeLeads}</b>`,
      `🙋 Мои в работе — <b>${myLeads}</b>`,
      ...(chatsConnected ? [`💬 Чаты в Telegram — <b>${waitingChats}</b>`] : []),
      `🛍 Заказы — <b>${orders}</b>`,
      "",
      "Новые придут сюда сразу. Панель — кнопка слева от поля ввода.",
    ].join("\n"),
    MENU_KEYBOARD
  );
}

async function handleStop(chatId) {
  const result = await Manager.updateMany(
    { "telegramChats.chatId": String(chatId) },
    { $pull: { telegramChats: { chatId: String(chatId) } } }
  );
  return send(
    chatId,
    result.modifiedCount
      ? "🔕 Уведомления на этом телефоне отключены.\n\nЧтобы включить снова — откройте панель, бот подключится сам."
      : "Уведомления здесь и так не подключены.",
    { remove_keyboard: true }
  );
}

async function handleMessage(msg) {
  if (msg.chat?.type !== "private" || !msg.text) return;
  const chatId = msg.chat.id;
  const text = msg.text.trim();
  const command = (name) => new RegExp(`^/${name}(@\\w+)?$`, "i").test(text);

  const start = text.match(/^\/start(?:@\w+)?(?:\s+(\S+))?$/i);
  if (start) return handleStart(msg, start[1]);
  if (command("leads") || text === BUTTON_LEADS) return replyLeads(chatId);
  if (command("orders") || text === BUTTON_ORDERS) return replyOrders(chatId);
  if (command("stop")) return handleStop(chatId);
  return send(chatId, HELP_TEXT);
}

// «Беру» under a Telegram-chat alert.
async function handleChatClaim(query, answer) {
  const manager = await linkedManagerByChat(query.from?.id);
  if (!manager) return answer("Этот Telegram не подключён к панели менеджера — войдите в панель.", true);

  const { outcome, conversation } = await claimConversation(String(query.data).slice(CHAT_PREFIX.length), manager);
  if (outcome === "claimed") {
    await answer("✅ Чат ваш! Ответьте клиенту в панели.");
    return announceConversationClaimed(conversation);
  }
  if (outcome === "already_yours") return answer("Этот чат уже ваш.");
  if (outcome === "taken") return answer(`Уже взял(а) ${conversation.assignedName || "другой менеджер"}`, true);
  return answer("Чат не найден.", true);
}

// «Беру» buttons — under a lead's own alert, under a /leads list, or under
// a Telegram-chat alert.
async function handleCallback(query) {
  const answer = (text, showAlert = false) =>
    call("answerCallbackQuery", { callback_query_id: query.id, text, show_alert: showAlert });
  const data = String(query.data || "");
  if (data.startsWith(CHAT_PREFIX)) return handleChatClaim(query, answer);
  if (!data.startsWith(CLAIM_PREFIX)) return answer("");

  const manager = await linkedManagerByChat(query.from?.id);
  if (!manager) return answer("Этот Telegram не подключён к панели менеджера — войдите в панель.", true);

  const { outcome, lead } = await claimLead(data.slice(CLAIM_PREFIX.length), manager);
  if (outcome === "claimed") {
    await answer("✅ Заявка ваша! Свяжитесь с клиентом.");
    await announceLeadClaimed(lead);
    // Tapped under a /leads list, not under the lead's own alert: there is
    // no alert of theirs to edit, so the contact arrives as a new message.
    const pressed = query.message;
    const fromOwnAlert = lead.telegramAlerts.some(
      (a) => String(a.chatId) === String(pressed?.chat?.id) && a.messageId === pressed?.message_id
    );
    if (!fromOwnAlert) {
      await send(
        query.from.id,
        leadAlertLines(lead, { revealPhone: true, header: "✅ <b>Заявка ваша</b>" }).join("\n"),
        leadKeyboard(lead, { claimable: false })
      );
    }
    return;
  }
  if (outcome === "already_yours") return answer("Эта заявка уже ваша.");
  if (outcome === "taken") return answer(`Уже взял(а) ${lead.assignedName || "другой менеджер"}`, true);
  if (outcome === "closed") return answer("Эта заявка уже закрыта.", true);
  return answer("Заявка не найдена.", true);
}

async function pollOnce() {
  const res = await fetch(`${API_BASE}/getUpdates`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      offset,
      timeout: 30,
      allowed_updates: [
        "message",
        "callback_query",
        "business_connection",
        "business_message",
        "edited_business_message",
        "deleted_business_messages",
      ],
    }),
  });
  const data = await res.json();
  if (!data.ok) {
    // e.g. 409 while another process polls the same token — back off
    // instead of hammering Telegram in a tight loop.
    console.error("Manager bot getUpdates failed:", data.description);
    await sleep(5000);
    return;
  }

  for (const update of data.result) {
    offset = update.update_id + 1;
    try {
      if (update.callback_query) await handleCallback(update.callback_query);
      else if (update.message) await handleMessage(update.message);
      else if (update.business_connection) await handleBusinessConnection(update.business_connection);
      else if (update.business_message) await handleBusinessMessage(update.business_message);
      else if (update.edited_business_message) await recordBusinessEdit(update.edited_business_message);
      else if (update.deleted_business_messages) await recordBusinessDeletion(update.deleted_business_messages);
    } catch (err) {
      console.error("Manager bot update handling error:", err.message);
    }
  }
}

async function pollLoop() {
  for (;;) {
    try {
      await pollOnce();
    } catch (err) {
      console.error("Manager bot polling error:", err.message);
      await sleep(3000);
    }
  }
}

// Compares first and only writes what differs: setMyName in particular is
// heavily rate-limited, and this runs on every server restart.
async function ensureProfile() {
  const me = await call("getMe");
  if (me?.username) botUsername = me.username;

  const [name, description, shortDescription, commands] = await Promise.all([
    call("getMyName"),
    call("getMyDescription"),
    call("getMyShortDescription"),
    call("getMyCommands"),
  ]);
  if (name && name.name !== PROFILE.name) await call("setMyName", { name: PROFILE.name });
  if (description && description.description !== PROFILE.description) {
    await call("setMyDescription", { description: PROFILE.description });
  }
  if (shortDescription && shortDescription.short_description !== PROFILE.shortDescription) {
    await call("setMyShortDescription", { short_description: PROFILE.shortDescription });
  }
  if (commands && JSON.stringify(commands) !== JSON.stringify(PROFILE.commands)) {
    await call("setMyCommands", { commands: PROFILE.commands });
  }
  if (MINI_APP_ENABLED) {
    await call("setChatMenuButton", { menu_button: { type: "web_app", text: "Панель", web_app: { url: MANAGER_URL } } });
  } else {
    console.warn(`Manager bot menu button not set — MANAGER_URL (${MANAGER_URL || "unset"}) must be https://.`);
  }
}

export const managerBotEnabled = Boolean(API_BASE);

if (API_BASE) {
  pollLoop();
  ensureProfile().catch((err) => console.error("Manager bot profile setup error:", err.message));
  console.log("Manager Telegram bot connected (polling)");
} else {
  console.warn("MANAGER_BOT_TOKEN is not set — @donpionmanagerbot is disabled (no manager notifications).");
}

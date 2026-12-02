// @donpionmanagerbot — a third bot/token, separate from the customer bot
// (telegramBot.js) and @donpionadminbot (adminTelegramBot.js). Pushes new
// leads and online orders to every linked manager chat and answers a few
// read-only commands. Anyone can find and /start a public bot, so every
// command that shows data first checks the chat is linked to an active
// Manager.
import crypto from "crypto";
import Manager from "../models/Manager.js";
import Lead from "../models/Lead.js";
import Order from "../models/Order.js";
import { escapeHtml } from "./escapeHtml.js";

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

const PROFILE = {
  name: "DonPion · Менеджер",
  shortDescription: "🌸 Рабочий бот менеджеров DonPion: заявки, заказы и склад — всегда под рукой.",
  description: [
    "🌸 DonPion · Менеджер",
    "",
    "Рабочий бот менеджеров цветочного бутика DonPion.",
    "",
    "📥 Мгновенно присылает новые заявки с сайта и из Instagram",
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

async function broadcast(managerFilter, html, replyMarkup) {
  const managers = await Manager.find({
    isActive: { $ne: false },
    "telegramChats.0": { $exists: true },
    ...managerFilter,
  }).select("telegramChats");
  const chatIds = new Set(managers.flatMap((m) => m.telegramChats.map((c) => c.chatId)));
  await Promise.all([...chatIds].map((chatId) => send(chatId, html, replyMarkup)));
}

// Fire-and-forget from controllers — never awaited, a slow or failed
// Telegram call must not hold up or fail the request that created the lead.
export function notifyManagersNewLead(lead) {
  if (!API_BASE) return;
  const lines = [
    lead.channel === "instagram" ? "📸 <b>Новое сообщение в Instagram</b>" : "📥 <b>Новая заявка с сайта</b>",
    "",
  ];
  if (lead.instagramUsername) lines.push(`👤 @${escapeHtml(lead.instagramUsername)}`);
  else if (lead.name) lines.push(`👤 ${escapeHtml(lead.name)}`);
  if (lead.phone) lines.push(`📞 ${escapeHtml(lead.phone)}`);
  if (lead.message) lines.push(`💬 ${escapeHtml(lead.message)}`);

  broadcast({}, lines.join("\n"), panelKeyboard("📥 Открыть заявки")).catch((err) =>
    console.error("Manager bot lead notification error:", err.message)
  );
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
    Lead.find({ status: "new" }).sort({ createdAt: -1 }).limit(LIST_LIMIT),
    Lead.countDocuments({ status: "new" }),
  ]);
  if (!total) return send(chatId, "✨ Новых заявок нет — всё обработано.");

  const lines = [`📥 <b>Новые заявки: ${total}</b>`, ""];
  leads.forEach((lead, i) => {
    const isInstagram = lead.channel === "instagram";
    const who = isInstagram ? (lead.instagramUsername ? `@${lead.instagramUsername}` : "Instagram") : lead.name || "Без имени";
    const head = [who, lead.phone].filter(Boolean).map(escapeHtml).join(" · ");
    lines.push(`${i + 1}. ${isInstagram ? "📸" : "💬"} <b>${head}</b> — ${formatWhen(lead.createdAt)}`);
    if (lead.message) lines.push(`      <i>«${escapeHtml(preview(lead.message))}»</i>`);
  });
  if (total > leads.length) lines.push("", `…и ещё ${total - leads.length} в панели`);

  return send(chatId, lines.join("\n"), panelKeyboard("📥 Открыть все заявки"));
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

  const [leads, orders] = await Promise.all([
    Lead.countDocuments({ status: "new" }),
    Order.countDocuments(visibleOrdersFilter(manager.branch)),
  ]);
  return send(
    chatId,
    [
      `🌸 <b>С возвращением, ${escapeHtml(manager.name)}!</b>`,
      "",
      "Сейчас ждут ответа:",
      `📥 Заявки — <b>${leads}</b>`,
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

async function pollOnce() {
  const res = await fetch(`${API_BASE}/getUpdates`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ offset, timeout: 30, allowed_updates: ["message"] }),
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
    if (!update.message) continue;
    try {
      await handleMessage(update.message);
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

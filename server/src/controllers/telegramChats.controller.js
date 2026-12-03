import asyncHandler from "express-async-handler";
import mongoose from "mongoose";
import { Readable } from "stream";
import TelegramBusinessConnection from "../models/TelegramBusinessConnection.js";
import TelegramConversation from "../models/TelegramConversation.js";
import TelegramMessage from "../models/TelegramMessage.js";
import Product from "../models/Product.js";
import {
  canMarkRead,
  claimConversation,
  conversationForManager,
  isConversationOwner,
  messageForPanel,
  messagePreview,
  pickConnection,
  releaseConversation,
  replyBlocker,
} from "../utils/telegramBusiness.js";
import {
  announceConversationClaimed,
  announceConversationReleased,
  fetchTelegramFile,
  markBusinessRead,
  sendBusinessPhoto,
  sendBusinessText,
} from "../utils/managerTelegramBot.js";

// Manager panel side of the shop's Telegram chats (manager/src/pages/
// Chats.tsx). Shared like leads: every manager sees every chat; the one who
// takes it — with «Беру», or simply by answering first — is the only one
// who can answer it.

const LIST_LIMIT = 100;
const PAGE_SIZE = 50;
const MAX_TEXT = 4096; // Telegram's own limit for one message

function fail(res, status, message) {
  res.status(status);
  throw new Error(message);
}

const loadConnections = () => TelegramBusinessConnection.find({}).lean();

// Chats of an account an admin rejected (or never approved) stay hidden.
async function approvedAccountIds() {
  return TelegramBusinessConnection.distinct("telegramUserId", { status: "approved" });
}

async function findConversation(req, res) {
  if (!mongoose.isValidObjectId(req.params.id)) fail(res, 404, "Чат не найден");
  const conversation = await TelegramConversation.findById(req.params.id);
  if (!conversation) fail(res, 404, "Чат не найден");
  if (!(await TelegramBusinessConnection.exists({ telegramUserId: conversation.accountId, status: "approved" }))) {
    fail(res, 404, "Чат не найден");
  }
  return conversation;
}

function describeAccounts(connections) {
  const live = connections.filter((c) => c.status === "approved" && c.isEnabled);
  return {
    connected: live.length > 0,
    accounts: live.map((c) => ({ name: c.name, username: c.username, canReply: c.canReply })),
  };
}

// The newest change of any message in the chat — the panel polls with it.
async function changeCursor(conversationId) {
  const latest = await TelegramMessage.findOne({ conversation: conversationId }).sort({ updatedAt: -1 }).select("updatedAt").lean();
  return latest?.updatedAt ?? new Date(0);
}

// Opening the chat (by whoever handles it) marks the customer's messages
// as read in Telegram too, if the account allowed the bot to.
function markReadIfOwner(conversation, manager, connection) {
  if (!isConversationOwner(conversation, manager) || !canMarkRead(conversation, connection)) return;
  const upTo = conversation.lastIncomingMessageId;
  TelegramConversation.updateOne({ _id: conversation._id }, { $max: { readMessageId: upTo } })
    .then(() => markBusinessRead(connection.connectionId, conversation.chatId, upTo))
    .catch((err) => console.error("Telegram chat mark-read error:", err.message));
}

// GET /api/manager/chats/summary — the nav badge: customers waiting in a
// chat that's free or mine.
export const getChatsSummary = asyncHandler(async (req, res) => {
  const accountIds = await approvedAccountIds();
  if (!accountIds.length) return res.json({ connected: false, free: 0, mineWaiting: 0 });
  const base = { accountId: { $in: accountIds }, waitingCount: { $gt: 0 } };
  const [free, mineWaiting] = await Promise.all([
    TelegramConversation.countDocuments({ ...base, assignedTo: null }),
    TelegramConversation.countDocuments({ ...base, assignedTo: req.manager._id }),
  ]);
  res.json({ connected: true, free, mineWaiting });
});

// GET /api/manager/chats?filter=all|free|mine
export const getChats = asyncHandler(async (req, res) => {
  const connections = await loadConnections();
  const accountIds = [...new Set(connections.filter((c) => c.status === "approved").map((c) => c.telegramUserId))];
  const base = { accountId: { $in: accountIds } };
  const { filter } = req.query;
  const query = filter === "free" ? { ...base, assignedTo: null } : filter === "mine" ? { ...base, assignedTo: req.manager._id } : base;

  const [conversations, free, mine] = await Promise.all([
    TelegramConversation.find(query).sort({ lastMessageAt: -1 }).limit(LIST_LIMIT).lean(),
    TelegramConversation.countDocuments({ ...base, assignedTo: null }),
    TelegramConversation.countDocuments({ ...base, assignedTo: req.manager._id }),
  ]);
  res.json({
    ...describeAccounts(connections),
    counts: { free, mine },
    items: conversations.map((c) => conversationForManager(c, req.manager, pickConnection(c, connections))),
  });
});

// GET /api/manager/chats/:id — the chat with its latest messages.
export const getChat = asyncHandler(async (req, res) => {
  const conversation = await findConversation(req, res);
  const [connections, docs, cursor] = await Promise.all([
    loadConnections(),
    TelegramMessage.find({ conversation: conversation._id }).sort({ messageId: -1 }).limit(PAGE_SIZE + 1).lean(),
    changeCursor(conversation._id),
  ]);
  const connection = pickConnection(conversation, connections);
  markReadIfOwner(conversation, req.manager, connection);
  res.json({
    conversation: conversationForManager(conversation, req.manager, connection),
    messages: docs.slice(0, PAGE_SIZE).reverse().map(messageForPanel),
    hasMore: docs.length > PAGE_SIZE,
    cursor,
  });
});

// GET /api/manager/chats/:id/messages?after=<ISO cursor> — everything new,
// edited or deleted since the cursor (inclusive — the panel merges by
// messageId, so a repeat is harmless, a miss is not).
// GET /api/manager/chats/:id/messages?before=<messageId> — an older page.
export const getChatMessages = asyncHandler(async (req, res) => {
  const conversation = await findConversation(req, res);

  if (req.query.before !== undefined) {
    const before = Number(req.query.before);
    if (!Number.isFinite(before)) fail(res, 400, "Некорректный параметр before");
    const docs = await TelegramMessage.find({ conversation: conversation._id, messageId: { $lt: before } })
      .sort({ messageId: -1 })
      .limit(PAGE_SIZE + 1)
      .lean();
    return res.json({ messages: docs.slice(0, PAGE_SIZE).reverse().map(messageForPanel), hasMore: docs.length > PAGE_SIZE });
  }

  const after = new Date(req.query.after);
  if (Number.isNaN(after.getTime())) fail(res, 400, "Некорректный параметр after");
  const [connections, docs] = await Promise.all([
    loadConnections(),
    TelegramMessage.find({ conversation: conversation._id, updatedAt: { $gte: after } }).sort({ updatedAt: 1 }).limit(200).lean(),
  ]);
  const connection = pickConnection(conversation, connections);
  markReadIfOwner(conversation, req.manager, connection);
  res.json({
    conversation: conversationForManager(conversation, req.manager, connection),
    messages: docs.map(messageForPanel),
    cursor: docs.length ? docs[docs.length - 1].updatedAt : after,
  });
});

// POST /api/manager/chats/:id/claim — «Беру».
export const claimChat = asyncHandler(async (req, res) => {
  const { outcome, conversation } = await claimConversation(req.params.id, req.manager);
  if (outcome === "not_found") fail(res, 404, "Чат не найден");
  if (outcome === "taken") fail(res, 409, `Чат уже ведёт ${conversation.assignedName || "другой менеджер"}`);
  if (outcome === "claimed") announceConversationClaimed(conversation);
  const connections = await loadConnections();
  res.json(conversationForManager(conversation, req.manager, pickConnection(conversation, connections)));
});

// POST /api/manager/chats/:id/release — owner only, back to everyone.
export const releaseChat = asyncHandler(async (req, res) => {
  const current = await findConversation(req, res);
  const released = await releaseConversation(current._id, req.manager);
  if (!released) fail(res, 403, "Вернуть чат может только тот, кто его ведёт");
  announceConversationReleased(released, `${req.manager.name} вернул(а) чат — он снова свободен.`);
  const connections = await loadConnections();
  res.json(conversationForManager(released, req.manager, pickConnection(released, connections)));
});

// Everything an answer needs, or a clear 4xx. Answering a free chat takes
// it first (atomically) — so two managers answering at once can't both
// write to the customer: one wins, the other gets 409.
async function prepareAnswer(req, res) {
  let conversation = await findConversation(req, res);
  if (conversation.assignedTo && !isConversationOwner(conversation, req.manager)) {
    fail(res, 409, `Чат ведёт ${conversation.assignedName || "другой менеджер"} — отвечает только он(а)`);
  }
  const connection = pickConnection(conversation, await loadConnections());
  const blocker = replyBlocker(conversation, connection);
  if (blocker) fail(res, 409, blocker);

  let claimedNow = false;
  if (!conversation.assignedTo) {
    const claim = await claimConversation(conversation._id, req.manager);
    if (claim.outcome === "taken") fail(res, 409, `Чат уже ведёт ${claim.conversation.assignedName || "другой менеджер"}`);
    if (claim.outcome === "not_found") fail(res, 404, "Чат не найден");
    claimedNow = claim.outcome === "claimed";
    conversation = claim.conversation;
  }
  return { conversation, connection, claimedNow };
}

function telegramError(description) {
  return `Telegram не принял сообщение${description ? `: ${description}` : ""}. Если клиент писал больше суток назад — ответьте из приложения Telegram магазина.`;
}

// The answer as stored + the chat after it. The same message can also come
// back as a business_message update and race this write — upsert, and the
// panel's sender wins either way.
async function storeAnswer(conversation, sent, manager, { text, media }) {
  const date = sent?.date ? new Date(sent.date * 1000) : new Date();
  const updated = await TelegramConversation.findByIdAndUpdate(
    conversation._id,
    { $set: { lastMessageText: messagePreview(text, media), lastDirection: "out", waitingCount: 0 }, $max: { lastMessageAt: date } },
    { new: true }
  );
  if (!sent?.message_id) return { message: null, conversation: updated };
  await TelegramMessage.updateOne(
    { conversation: conversation._id, messageId: sent.message_id },
    { $set: { sentBy: manager._id, sentByName: manager.name }, $setOnInsert: { direction: "out", text, media, date } },
    { upsert: true }
  );
  const message = await TelegramMessage.findOne({ conversation: conversation._id, messageId: sent.message_id }).lean();
  return { message, conversation: updated };
}

async function respondWithAnswer(req, res, { conversation, connection, claimedNow }, stored) {
  if (claimedNow) announceConversationClaimed(conversation);
  res.status(201).json({
    message: stored.message ? messageForPanel(stored.message) : null,
    conversation: conversationForManager(stored.conversation, req.manager, connection),
  });
}

// POST /api/manager/chats/:id/messages — body: { text }
export const sendChatMessage = asyncHandler(async (req, res) => {
  const text = String(req.body.text ?? "").trim();
  if (!text) fail(res, 400, "Напишите сообщение");
  if (text.length > MAX_TEXT) fail(res, 400, `Сообщение длиннее ${MAX_TEXT} символов — Telegram такое не примет`);

  const prepared = await prepareAnswer(req, res);
  const sent = await sendBusinessText(prepared.connection.connectionId, prepared.conversation.chatId, text);
  if (!sent.ok) fail(res, 502, telegramError(sent.description));
  const stored = await storeAnswer(prepared.conversation, sent.result, req.manager, { text, media: null });
  await respondWithAnswer(req, res, prepared, stored);
});

function formatSum(amount) {
  return `${Number(amount || 0).toLocaleString("ru-RU")} сум`;
}

// POST /api/manager/chats/:id/product — body: { productId }. A bouquet card
// from the catalog: its photo, name, price and a link to it on the site.
export const sendChatProduct = asyncHandler(async (req, res) => {
  if (!mongoose.isValidObjectId(req.body.productId)) fail(res, 400, "Выберите букет");
  const product = await Product.findById(req.body.productId).select("name slug price images");
  if (!product) fail(res, 404, "Букет не найден");
  const image = product.images?.[0];
  if (!image) fail(res, 400, "У этого букета нет фото");
  // Telegram downloads the photo itself, so it needs a public address —
  // same as the assembly-photo send in orders.controller.js.
  const photoUrl = /^https?:\/\//.test(image) ? image : `${(process.env.SERVER_PUBLIC_URL || "").replace(/\/+$/, "")}${image}`;
  if (!/^https?:\/\//.test(photoUrl)) fail(res, 500, "Не настроен SERVER_PUBLIC_URL — Telegram не сможет скачать фото");

  const siteUrl = (process.env.CLIENT_URL || "").replace(/\/+$/, "");
  const caption = [`🌸 ${product.name}`, formatSum(product.price), siteUrl && `${siteUrl}/flowers/${product.slug}`].filter(Boolean).join("\n");

  const prepared = await prepareAnswer(req, res);
  const sent = await sendBusinessPhoto(prepared.connection.connectionId, prepared.conversation.chatId, photoUrl, caption);
  if (!sent.ok) fail(res, 502, telegramError(sent.description));
  const sizes = sent.result?.photo || [];
  const media = { kind: "photo", fileId: sizes.length ? sizes[sizes.length - 1].file_id : "", mimeType: "image/jpeg" };
  const stored = await storeAnswer(prepared.conversation, sent.result, req.manager, { text: caption, media });
  await respondWithAnswer(req, res, prepared, stored);
});

const TYPES_BY_EXTENSION = {
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
  gif: "image/gif",
  mp4: "video/mp4",
  mov: "video/quicktime",
  webm: "video/webm",
  oga: "audio/ogg",
  ogg: "audio/ogg",
  mp3: "audio/mpeg",
  m4a: "audio/mp4",
  pdf: "application/pdf",
};

// GET /api/manager/chats/:id/files/:messageId — the photo/voice/file of one
// message, streamed from Telegram (bot API downloads are capped at 20 MB).
export const getChatFile = asyncHandler(async (req, res) => {
  const conversation = await findConversation(req, res);
  const messageId = Number(req.params.messageId);
  if (!Number.isInteger(messageId)) fail(res, 404, "Файл не найден");
  const message = await TelegramMessage.findOne({ conversation: conversation._id, messageId }).lean();
  if (!message?.media?.fileId || message.deletedAt) fail(res, 404, "Файл не найден");

  const file = await fetchTelegramFile(message.media.fileId);
  if (!file) fail(res, 502, "Telegram не отдал файл — возможно, он больше 20 МБ. Откройте его в приложении Telegram.");
  const extension = file.filePath.split(".").pop().toLowerCase();
  res.setHeader("Content-Type", message.media.mimeType || TYPES_BY_EXTENSION[extension] || file.contentType || "application/octet-stream");
  res.setHeader("Cache-Control", "private, max-age=86400");
  if (message.media.fileName) {
    res.setHeader("Content-Disposition", `inline; filename*=UTF-8''${encodeURIComponent(message.media.fileName)}`);
  }
  Readable.fromWeb(file.body)
    .on("error", (err) => {
      console.error("Telegram file stream error:", err.message);
      res.destroy(err);
    })
    .pipe(res);
});

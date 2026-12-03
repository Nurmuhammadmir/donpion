// Telegram Business inbox — the data side only (no Telegram API calls here;
// those live in managerTelegramBot.js, which feeds updates in and sends the
// answers out). The shop's Telegram account connects @donpionmanagerbot in
// Telegram's own settings; customers keep writing to that account as usual,
// and every message lands here as a conversation the managers share — free
// until someone takes it, like leads (see leadClaims.js).
import mongoose from "mongoose";
import TelegramBusinessConnection from "../models/TelegramBusinessConnection.js";
import TelegramConversation from "../models/TelegramConversation.js";
import TelegramMessage from "../models/TelegramMessage.js";
import SiteSettings from "../models/SiteSettings.js";

// Telegram's own rule: a business bot can answer only in chats that had an
// incoming message in the last 24 hours (BusinessBotRights.can_reply).
export const REPLY_WINDOW_MS = 24 * 60 * 60 * 1000;
// A free chat re-alerts every manager at most this often…
const FREE_ALERT_QUIET_MS = 30 * 60 * 1000;
// …and a taken one pings its manager at most this often.
const OWNER_PING_QUIET_MS = 5 * 60 * 1000;

const MEDIA_LABELS = {
  photo: "📷 Фото",
  video: "🎬 Видео",
  animation: "🎞 GIF",
  video_note: "📹 Видеосообщение",
  voice: "🎤 Голосовое",
  audio: "🎵 Аудио",
  document: "📎 Файл",
  location: "📍 Геопозиция",
  contact: "👤 Контакт",
  other: "💬 Сообщение — откройте в Telegram",
};

export function mediaLabel(media) {
  if (!media) return "";
  if (media.kind === "sticker") return `${media.emoji || "🖼"} Стикер`;
  if (media.kind === "document" && media.fileName) return `📎 ${media.fileName}`;
  return MEDIA_LABELS[media.kind] || MEDIA_LABELS.other;
}

export function extractMedia(msg) {
  if (msg.photo?.length) return { kind: "photo", fileId: msg.photo[msg.photo.length - 1].file_id, mimeType: "image/jpeg" };
  // animation messages also carry `document` — check it first.
  if (msg.animation) {
    const a = msg.animation;
    return { kind: "animation", fileId: a.file_id, mimeType: a.mime_type || "video/mp4", fileName: a.file_name || "", duration: a.duration ?? null };
  }
  if (msg.video) {
    const v = msg.video;
    return { kind: "video", fileId: v.file_id, mimeType: v.mime_type || "video/mp4", fileName: v.file_name || "", duration: v.duration ?? null };
  }
  if (msg.video_note) return { kind: "video_note", fileId: msg.video_note.file_id, mimeType: "video/mp4", duration: msg.video_note.duration ?? null };
  if (msg.voice) return { kind: "voice", fileId: msg.voice.file_id, mimeType: msg.voice.mime_type || "audio/ogg", duration: msg.voice.duration ?? null };
  if (msg.audio) {
    const a = msg.audio;
    return { kind: "audio", fileId: a.file_id, mimeType: a.mime_type || "audio/mpeg", fileName: a.file_name || a.title || "", duration: a.duration ?? null };
  }
  if (msg.document) {
    const d = msg.document;
    return { kind: "document", fileId: d.file_id, mimeType: d.mime_type || "", fileName: d.file_name || "" };
  }
  if (msg.sticker) {
    // Only a plain .webp sticker can be shown as a picture; animated (.tgs)
    // and video (.webm) ones are shown as their emoji.
    const still = !msg.sticker.is_animated && !msg.sticker.is_video;
    return { kind: "sticker", fileId: still ? msg.sticker.file_id : "", mimeType: still ? "image/webp" : "", emoji: msg.sticker.emoji || "" };
  }
  if (msg.location) return { kind: "location", latitude: msg.location.latitude, longitude: msg.location.longitude };
  if (msg.contact) {
    const c = msg.contact;
    return { kind: "contact", phone: c.phone_number || "", contactName: [c.first_name, c.last_name].filter(Boolean).join(" ") };
  }
  if (!msg.text && !msg.caption) return { kind: "other" };
  return null;
}

// One line for chat lists and bot alerts: the text, or what was sent.
export function messagePreview(text, media) {
  const flat = String(text || "").replace(/\s+/g, " ").trim();
  const label = mediaLabel(media);
  const line = flat ? (media ? `${label.split(" ")[0]} ${flat}` : flat) : label;
  return line.length > 200 ? `${line.slice(0, 199)}…` : line;
}

export function customerName(conversation) {
  return [conversation.firstName, conversation.lastName].filter(Boolean).join(" ") || "Клиент";
}

async function isOwnersOwnAccount(telegramUserId) {
  // The owner's Telegram is already known from @donpionadminbot (see
  // adminTelegramBot.js) — their own account needs nobody's approval.
  const settings = await SiteSettings.findOne({ key: "homepage" }).select("telegramOwnerChatId").lean();
  return Boolean(settings?.telegramOwnerChatId) && String(settings.telegramOwnerChatId) === String(telegramUserId);
}

// business_connection update → the stored connection.
// → { connection, created, before: { isEnabled, canReply } | null } or null.
export async function recordConnection(bc) {
  const userId = bc?.user?.id;
  if (!bc?.id || userId === undefined) return null;
  const rights = bc.rights || {};
  const fields = {
    telegramUserId: String(userId),
    userChatId: bc.user_chat_id !== undefined ? String(bc.user_chat_id) : "",
    name: [bc.user.first_name, bc.user.last_name].filter(Boolean).join(" "),
    username: bc.user.username || "",
    isEnabled: bc.is_enabled !== false,
    // `rights` since Bot API 9.0; older payloads had a bare `can_reply`.
    canReply: Boolean(rights.can_reply ?? bc.can_reply),
    canRead: Boolean(rights.can_read_messages),
  };

  const existing = await TelegramBusinessConnection.findOne({ connectionId: bc.id });
  if (existing) {
    const before = { isEnabled: existing.isEnabled, canReply: existing.canReply };
    existing.set(fields);
    await existing.save();
    return { connection: existing, created: false, before };
  }

  // Reconnecting gives a new connection id — the account keeps the
  // decision it already had (approved or rejected) instead of asking again.
  const previous = await TelegramBusinessConnection.findOne({ telegramUserId: fields.telegramUserId, status: { $ne: "pending" } }).sort({
    decidedAt: -1,
  });
  const owner = !previous && (await isOwnersOwnAccount(fields.telegramUserId));
  const status = previous?.status || (owner ? "approved" : "pending");
  try {
    const connection = await TelegramBusinessConnection.create({
      connectionId: bc.id,
      ...fields,
      status,
      decidedBy: previous?.decidedBy || (owner ? "владелец — свой аккаунт" : ""),
      decidedAt: status === "pending" ? null : new Date(),
    });
    return { connection, created: true, before: null };
  } catch (err) {
    if (err.code === 11000) return recordConnection(bc); // the same update twice at once
    throw err;
  }
}

function approvedConnection(connectionId) {
  if (!connectionId) return null;
  return TelegramBusinessConnection.findOne({ connectionId, status: "approved" });
}

// business_message update → stored message (+ its conversation).
// → null when ignored (unknown/unapproved account, not a private chat), else
// { conversation, created, incoming, newConversation } — created:false is
// a message already stored (the echo of an answer sent from the panel).
export async function recordBusinessMessage(msg) {
  if (msg?.chat?.type !== "private") return null;
  const connection = await approvedConnection(msg.business_connection_id);
  if (!connection) return null;

  const incoming = String(msg.from?.id) !== connection.telegramUserId;
  const date = new Date((msg.date || Math.floor(Date.now() / 1000)) * 1000);
  const media = extractMedia(msg);
  const text = msg.text ?? msg.caption ?? "";

  const upserted = await TelegramConversation.findOneAndUpdate(
    { accountId: connection.telegramUserId, chatId: String(msg.chat.id) },
    {
      $set: {
        connectionId: connection.connectionId,
        firstName: msg.chat.first_name || "",
        lastName: msg.chat.last_name || "",
        username: msg.chat.username || "",
      },
    },
    { upsert: true, new: true, includeResultMetadata: true }
  );
  const conversation = upserted.value;
  const newConversation = !upserted.lastErrorObject?.updatedExisting;

  let inserted;
  try {
    inserted = await TelegramMessage.updateOne(
      { conversation: conversation._id, messageId: msg.message_id },
      { $setOnInsert: { direction: incoming ? "in" : "out", text, media, date, sentBy: null, sentByName: "" } },
      { upsert: true }
    );
  } catch (err) {
    if (err.code === 11000) return { conversation, created: false, incoming, newConversation };
    throw err;
  }
  if (!inserted.upsertedCount) return { conversation, created: false, incoming, newConversation };

  const preview = messagePreview(text, media);
  const update = incoming
    ? {
        $set: { lastMessageText: preview, lastDirection: "in" },
        $max: { lastMessageAt: date, lastIncomingAt: date, lastIncomingMessageId: msg.message_id },
        $inc: { waitingCount: 1 },
      }
    : // Answered — whether from the panel or typed in the Telegram app itself.
      { $set: { lastMessageText: preview, lastDirection: "out", waitingCount: 0 }, $max: { lastMessageAt: date } };
  const updated = await TelegramConversation.findByIdAndUpdate(conversation._id, update, { new: true });
  return { conversation: updated, created: true, incoming, newConversation };
}

async function conversationOf(connectionId, chatId) {
  const connection = await approvedConnection(connectionId);
  if (!connection || chatId === undefined) return null;
  return TelegramConversation.findOne({ accountId: connection.telegramUserId, chatId: String(chatId) }).select("_id");
}

// edited_business_message update.
export async function recordBusinessEdit(msg) {
  const conversation = await conversationOf(msg?.business_connection_id, msg?.chat?.id);
  if (!conversation) return null;
  return TelegramMessage.findOneAndUpdate(
    { conversation: conversation._id, messageId: msg.message_id, deletedAt: null },
    {
      $set: {
        text: msg.text ?? msg.caption ?? "",
        media: extractMedia(msg),
        editedAt: new Date((msg.edit_date || Math.floor(Date.now() / 1000)) * 1000),
      },
    },
    { new: true }
  );
}

// deleted_business_messages update. The text goes too — if the customer
// took it back, the panel shouldn't keep showing it.
export async function recordBusinessDeletion(deleted) {
  const conversation = await conversationOf(deleted?.business_connection_id, deleted?.chat?.id);
  if (!conversation || !Array.isArray(deleted.message_ids)) return 0;
  const result = await TelegramMessage.updateMany(
    { conversation: conversation._id, messageId: { $in: deleted.message_ids }, deletedAt: null },
    { $set: { deletedAt: new Date(), text: "", media: null } }
  );
  return result.modifiedCount;
}

export function isConversationOwner(conversation, manager) {
  return Boolean(conversation?.assignedTo) && String(conversation.assignedTo) === String(manager._id);
}

// «Беру» for a chat — the same one-atomic-update race as claimLead().
// → { outcome: "claimed"|"already_yours"|"taken"|"not_found", conversation }
export async function claimConversation(id, manager) {
  if (!mongoose.isValidObjectId(id)) return { outcome: "not_found" };
  const conversation = await TelegramConversation.findOneAndUpdate(
    { _id: id, assignedTo: null },
    { $set: { assignedTo: manager._id, assignedName: manager.name, assignedAt: new Date() } },
    { new: true }
  );
  if (conversation) return { outcome: "claimed", conversation };
  const current = await TelegramConversation.findById(id);
  if (!current) return { outcome: "not_found" };
  if (isConversationOwner(current, manager)) return { outcome: "already_yours", conversation: current };
  return { outcome: "taken", conversation: current };
}

// Owner only → the conversation, or null if it wasn't theirs.
export function releaseConversation(id, manager) {
  if (!mongoose.isValidObjectId(id)) return Promise.resolve(null);
  return TelegramConversation.findOneAndUpdate(
    { _id: id, assignedTo: manager._id },
    { $set: { assignedTo: null, assignedName: "", assignedAt: null } },
    { new: true }
  );
}

// true for exactly one caller per quiet period — a customer sending five
// messages in a row is one alert, not five.
export async function takeFreeAlertSlot(conversationId) {
  const cutoff = new Date(Date.now() - FREE_ALERT_QUIET_MS);
  const result = await TelegramConversation.updateOne(
    { _id: conversationId, assignedTo: null, $or: [{ alertedAt: null }, { alertedAt: { $lt: cutoff } }] },
    { $set: { alertedAt: new Date() } }
  );
  return result.modifiedCount === 1;
}

export async function takeOwnerPingSlot(conversationId, managerId) {
  const cutoff = new Date(Date.now() - OWNER_PING_QUIET_MS);
  const result = await TelegramConversation.updateOne(
    { _id: conversationId, assignedTo: managerId, $or: [{ ownerPingedAt: null }, { ownerPingedAt: { $lt: cutoff } }] },
    { $set: { ownerPingedAt: new Date() } }
  );
  return result.modifiedCount === 1;
}

// The connection to answer a conversation through: its own if still live,
// else the account's newest live one (after a reconnect), else its own
// anyway so replyBlocker() can say what's wrong with it.
export function pickConnection(conversation, connections) {
  const live = (c) => c.status === "approved" && c.isEnabled;
  const own = connections.find((c) => c.connectionId === conversation.connectionId);
  if (own && live(own)) return own;
  const latest = connections
    .filter((c) => c.telegramUserId === conversation.accountId && live(c))
    .sort((a, b) => new Date(b.updatedAt) - new Date(a.updatedAt))[0];
  return latest || own || null;
}

// Why a manager can't answer this chat from the panel right now, or null.
export function replyBlocker(conversation, connection, now = Date.now()) {
  if (!connection || connection.status !== "approved") {
    return "Telegram-аккаунт магазина не подключён к панели — ответьте из приложения Telegram.";
  }
  if (!connection.isEnabled) return "Бот отключён в настройках Telegram Business магазина — ответьте из приложения Telegram.";
  if (!connection.canReply) {
    return "Боту не разрешено отвечать. В Telegram магазина: Настройки → Telegram для бизнеса → Чат-боты — разрешите ему отвечать на сообщения.";
  }
  const lastIncoming = conversation.lastIncomingAt ? new Date(conversation.lastIncomingAt).getTime() : 0;
  if (now - lastIncoming > REPLY_WINDOW_MS) {
    return "Клиент писал больше суток назад — Telegram даёт отвечать через бота только 24 часа после его сообщения. Ответьте из приложения Telegram магазина или дождитесь, когда клиент напишет снова.";
  }
  return null;
}

export function canMarkRead(conversation, connection, now = Date.now()) {
  if (!connection || connection.status !== "approved" || !connection.isEnabled || !connection.canRead) return false;
  const last = conversation.lastIncomingMessageId;
  if (!last || (conversation.readMessageId && conversation.readMessageId >= last)) return false;
  const lastIncoming = conversation.lastIncomingAt ? new Date(conversation.lastIncomingAt).getTime() : 0;
  return now - lastIncoming <= REPLY_WINDOW_MS;
}

// What the manager panel gets — no alert bookkeeping, plus whether (and
// why not) this manager can answer.
export function conversationForManager(conversation, manager, connection) {
  const c = typeof conversation.toObject === "function" ? conversation.toObject() : { ...conversation };
  const lastIncoming = c.lastIncomingAt ? new Date(c.lastIncomingAt).getTime() : null;
  return {
    _id: c._id,
    chatId: c.chatId,
    name: customerName(c),
    username: c.username,
    lastMessageAt: c.lastMessageAt,
    lastMessageText: c.lastMessageText,
    lastDirection: c.lastDirection,
    waitingCount: c.waitingCount,
    assignedTo: c.assignedTo ? String(c.assignedTo) : null,
    assignedName: c.assignedName,
    assignedAt: c.assignedAt,
    isMine: isConversationOwner(c, manager),
    replyBlocker: replyBlocker(c, connection),
    replyWindowEndsAt: lastIncoming ? new Date(lastIncoming + REPLY_WINDOW_MS) : null,
    account: connection ? { name: connection.name, username: connection.username } : null,
    createdAt: c.createdAt,
  };
}

export function messageForPanel(m) {
  const media = m.media
    ? {
        kind: m.media.kind,
        fileName: m.media.fileName,
        mimeType: m.media.mimeType,
        duration: m.media.duration,
        emoji: m.media.emoji,
        latitude: m.media.latitude,
        longitude: m.media.longitude,
        phone: m.media.phone,
        contactName: m.media.contactName,
        hasFile: Boolean(m.media.fileId),
        label: mediaLabel(m.media),
      }
    : null;
  return {
    _id: m._id,
    messageId: m.messageId,
    direction: m.direction,
    text: m.text,
    media,
    sentByName: m.sentByName,
    fromPanel: Boolean(m.sentBy),
    date: m.date,
    editedAt: m.editedAt,
    deletedAt: m.deletedAt,
    updatedAt: m.updatedAt,
  };
}

// After a manager is turned off or deleted, the chats they held go back to
// everyone — same as their leads (managersAdmin.controller.js).
export async function conversationsHeldBy(managerId) {
  return TelegramConversation.find({ assignedTo: managerId }).select("_id");
}

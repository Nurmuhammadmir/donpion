import asyncHandler from "express-async-handler";
import mongoose from "mongoose";
import TelegramBusinessConnection from "../models/TelegramBusinessConnection.js";
import TelegramConversation from "../models/TelegramConversation.js";
import { announceConnectionDecision, getBotBusinessInfo } from "../utils/managerTelegramBot.js";

// Admin side of the shop's Telegram account (admin/src/pages/Managers.tsx):
// which Telegram Business accounts may feed the managers' chat inbox.
// Telegram lets any Premium user connect our public bot to THEIR account,
// so nothing reaches managers until an admin approves it here (the owner's
// own account is approved automatically — see telegramBusiness.js).

function fail(res, status, message) {
  res.status(status);
  throw new Error(message);
}

// The shop's Telegram is one account for the whole business — only the
// CEO / head office decides on it, never a branch-pinned admin.
function requireHeadOffice(req, res) {
  if (req.admin.role !== "superadmin" && req.admin.branch) {
    fail(res, 403, "Telegram магазина подключает только главный администратор");
  }
}

function describe(connection, chats = 0) {
  return {
    id: connection._id,
    name: connection.name,
    username: connection.username,
    status: connection.status,
    isEnabled: connection.isEnabled,
    canReply: connection.canReply,
    canRead: connection.canRead,
    decidedBy: connection.decidedBy,
    decidedAt: connection.decidedAt,
    createdAt: connection.createdAt,
    chats,
  };
}

// GET /api/admin/telegram-business
export const getTelegramBusiness = asyncHandler(async (req, res) => {
  requireHeadOffice(req, res);
  const [bot, connections, chatCounts] = await Promise.all([
    getBotBusinessInfo(),
    TelegramBusinessConnection.find({}).sort({ createdAt: -1 }).lean(),
    TelegramConversation.aggregate([{ $group: { _id: "$accountId", chats: { $sum: 1 } } }]),
  ]);
  const chatsByAccount = new Map(chatCounts.map((c) => [c._id, c.chats]));
  // One row per account: a reconnect leaves the old connection behind
  // (disabled) — only the newest one says anything useful.
  const seen = new Set();
  const latest = connections.filter((c) => !seen.has(c.telegramUserId) && seen.add(c.telegramUserId));
  res.json({
    bot,
    connections: latest.map((c) => describe(c, chatsByAccount.get(c.telegramUserId) || 0)),
  });
});

function decide(status) {
  return asyncHandler(async (req, res) => {
    requireHeadOffice(req, res);
    if (!mongoose.isValidObjectId(req.params.id)) fail(res, 404, "Подключение не найдено");
    const connection = await TelegramBusinessConnection.findById(req.params.id);
    if (!connection) fail(res, 404, "Подключение не найдено");
    if (connection.status !== status) {
      // Every connection of the same account gets the decision — so an old
      // one can't keep feeding (or keep being blocked) after a reconnect.
      await TelegramBusinessConnection.updateMany(
        { telegramUserId: connection.telegramUserId },
        { $set: { status, decidedBy: req.admin.name || req.admin.email || "администратор", decidedAt: new Date() } }
      );
      const fresh = await TelegramBusinessConnection.findById(connection._id);
      announceConnectionDecision(fresh);
      return res.json(describe(fresh, await TelegramConversation.countDocuments({ accountId: fresh.telegramUserId })));
    }
    res.json(describe(connection, await TelegramConversation.countDocuments({ accountId: connection.telegramUserId })));
  });
}

// POST /api/admin/telegram-business/:id/approve
export const approveConnection = decide("approved");
// POST /api/admin/telegram-business/:id/reject
export const rejectConnection = decide("rejected");

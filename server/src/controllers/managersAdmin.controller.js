import asyncHandler from "express-async-handler";
import mongoose from "mongoose";
import Manager from "../models/Manager.js";
import Branch from "../models/Branch.js";
import Lead from "../models/Lead.js";
import { releaseLead } from "../utils/leadClaims.js";
import { conversationsHeldBy, releaseConversation } from "../utils/telegramBusiness.js";
import { announceConversationReleased, announceLeadReleased, notifyChatsUnlinked } from "../utils/managerTelegramBot.js";

// Admin side of manager accounts (admin/src/pages/Managers.tsx): who can log
// into manager.donpion.uz, and for which branch. The Manager model calls the
// login `email` for history; here it's `login` both ways.

const LOGIN_RE = /^[a-z0-9._@-]{3,40}$/;
const LOGIN_RULE = "Логин — от 3 до 40 символов: латинские буквы, цифры, точка, дефис, _ или @";
const MIN_PASSWORD = 6;
const STATS_DAYS = 30;

// The CEO (superadmin), or a head-office account with no branch, manages
// every manager; a branch-pinned admin only its own branch's.
function branchScope(admin) {
  return admin.role === "superadmin" || !admin.branch ? null : admin.branch;
}

function fail(res, status, message) {
  res.status(status);
  throw new Error(message);
}

const normalizeLogin = (value) => String(value ?? "").trim().toLowerCase();

async function resolveBranch(res, admin, branchId) {
  const scope = branchScope(admin);
  if (scope) return scope; // a pinned admin can only ever add to its own branch
  if (!mongoose.isValidObjectId(branchId)) fail(res, 400, "Выберите филиал");
  const branch = await Branch.findById(branchId).select("_id");
  if (!branch) fail(res, 400, "Филиал не найден");
  return branch._id;
}

async function assertLoginFree(res, login, exceptId) {
  const taken = await Manager.exists({ email: login, ...(exceptId ? { _id: { $ne: exceptId } } : {}) });
  if (taken) fail(res, 400, `Логин «${login}» уже занят`);
}

async function findScoped(req, res) {
  if (!mongoose.isValidObjectId(req.params.id)) fail(res, 404, "Менеджер не найден");
  const scope = branchScope(req.admin);
  const manager = await Manager.findOne({ _id: req.params.id, ...(scope ? { branch: scope } : {}) });
  if (!manager) fail(res, 404, "Менеджер не найден");
  return manager;
}

// Turning a manager off (or deleting them) mustn't strand the leads and
// Telegram chats they were holding — those go back to everyone, with a
// fresh Telegram alert.
async function releaseHeldWork(manager) {
  const held = await Lead.find({ assignedTo: manager._id, status: { $ne: "closed" } }).select("_id");
  for (const { _id } of held) {
    const lead = await releaseLead(_id, manager);
    if (lead) announceLeadReleased(lead, `${manager.name} больше не принимает заявки — заявка снова свободна.`);
  }
  for (const { _id } of await conversationsHeldBy(manager._id)) {
    const conversation = await releaseConversation(_id, manager);
    if (conversation) announceConversationReleased(conversation, `${manager.name} больше не ведёт чаты — чат снова свободен.`);
  }
}

// Name for each manager's branch + their last-30-days claim record: how
// many leads they took and how fast (claim time minus lead arrival).
async function describe(managers) {
  const since = new Date(Date.now() - STATS_DAYS * 24 * 60 * 60 * 1000);
  const [branches, stats] = await Promise.all([
    Branch.find({ _id: { $in: managers.map((m) => m.branch) } }).select("name"),
    Lead.aggregate([
      { $match: { assignedTo: { $in: managers.map((m) => m._id) }, assignedAt: { $gte: since } } },
      { $group: { _id: "$assignedTo", taken: { $sum: 1 }, avgMs: { $avg: { $subtract: ["$assignedAt", "$createdAt"] } } } },
    ]),
  ]);
  const branchName = new Map(branches.map((b) => [String(b._id), b.name]));
  const statsById = new Map(stats.map((s) => [String(s._id), s]));

  return managers.map((m) => {
    const s = statsById.get(String(m._id));
    return {
      id: m._id,
      name: m.name,
      login: m.email,
      branch: m.branch ? { id: m.branch, name: branchName.get(String(m.branch)) || "—" } : null,
      isActive: m.isActive !== false,
      telegramChatCount: m.telegramChats?.length ?? 0,
      createdAt: m.createdAt,
      leadsTaken: s?.taken ?? 0,
      avgClaimMs: s ? Math.round(s.avgMs) : null,
    };
  });
}

// GET /api/admin/managers  (admin)
export const listManagers = asyncHandler(async (req, res) => {
  const scope = branchScope(req.admin);
  const managers = await Manager.find(scope ? { branch: scope } : {}).sort({ createdAt: 1 });
  res.json(await describe(managers));
});

// POST /api/admin/managers  (admin) — body: { name, login, password, branch }
export const createManager = asyncHandler(async (req, res) => {
  const name = String(req.body.name ?? "").trim();
  const login = normalizeLogin(req.body.login);
  const password = String(req.body.password ?? "");
  if (!name) fail(res, 400, "Укажите имя менеджера");
  if (!LOGIN_RE.test(login)) fail(res, 400, LOGIN_RULE);
  if (password.length < MIN_PASSWORD) fail(res, 400, `Пароль — минимум ${MIN_PASSWORD} символов`);
  const branch = await resolveBranch(res, req.admin, req.body.branch);
  await assertLoginFree(res, login);

  const manager = await Manager.create({ name, email: login, passwordHash: await Manager.hashPassword(password), branch });
  const [described] = await describe([manager]);
  res.status(201).json(described);
});

// PATCH /api/admin/managers/:id  (admin) — any of { name, login, password, branch, isActive }
export const updateManager = asyncHandler(async (req, res) => {
  const manager = await findScoped(req, res);
  const { name, login, password, branch, isActive } = req.body;

  if (name !== undefined) {
    const trimmed = String(name).trim();
    if (!trimmed) fail(res, 400, "Укажите имя менеджера");
    manager.name = trimmed;
  }
  if (login !== undefined) {
    const normalized = normalizeLogin(login);
    if (!LOGIN_RE.test(normalized)) fail(res, 400, LOGIN_RULE);
    if (normalized !== manager.email) await assertLoginFree(res, normalized, manager._id);
    manager.email = normalized;
  }
  if (branch !== undefined) manager.branch = await resolveBranch(res, req.admin, branch);

  // A new password ends the old sessions and unlinks the old phones: a
  // reset is usually "this person shouldn't get in any more".
  let unlinkedChats = [];
  if (password !== undefined && password !== "") {
    if (String(password).length < MIN_PASSWORD) fail(res, 400, `Пароль — минимум ${MIN_PASSWORD} символов`);
    manager.passwordHash = await Manager.hashPassword(String(password));
    manager.passwordChangedAt = new Date();
    unlinkedChats = manager.telegramChats.map((c) => c.chatId);
    manager.telegramChats = [];
  }

  const deactivating = isActive !== undefined && !isActive && manager.isActive !== false;
  if (isActive !== undefined) manager.isActive = Boolean(isActive);

  await manager.save();
  notifyChatsUnlinked(unlinkedChats);
  if (deactivating) await releaseHeldWork(manager);

  const [described] = await describe([manager]);
  res.json(described);
});

// DELETE /api/admin/managers/:id  (admin)
export const deleteManager = asyncHandler(async (req, res) => {
  const manager = await findScoped(req, res);
  await releaseHeldWork(manager);
  await manager.deleteOne();
  res.json({ message: "Менеджер удалён" });
});

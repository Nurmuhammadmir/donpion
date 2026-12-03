import asyncHandler from "express-async-handler";
import mongoose from "mongoose";
import Lead from "../models/Lead.js";
import { sendTelegramMessage } from "../utils/telegramBot.js";
import { announceLeadClaimed, announceLeadReleased, notifyManagersNewLead } from "../utils/managerTelegramBot.js";
import { claimLead, isLeadOwner, maskPhone, releaseLead } from "../utils/leadClaims.js";
import { escapeHtml } from "../utils/escapeHtml.js";

// Every list keeps the newest few hundred — the panel polls this.
const LEADS_LIST_LIMIT = 300;

// POST /api/leads  (public, no login — site's general "Задать вопрос" form)
export const createSiteLead = asyncHandler(async (req, res) => {
  const { name, phone, message } = req.body;
  if (!String(name || "").trim() || !String(phone || "").trim()) {
    res.status(400);
    throw new Error("Укажите имя и телефон");
  }

  const trimmedMessage = message ? String(message).trim().slice(0, 2000) : "";

  const lead = await Lead.create({
    channel: "site_form", // never trust a client-supplied channel
    name: String(name).trim(),
    phone: String(phone).trim(),
    message: trimmedMessage,
    messages: trimmedMessage ? [{ text: trimmedMessage }] : [],
  });

  const adminChatId = process.env.ADMIN_TELEGRAM_CHAT_ID;
  if (adminChatId) {
    const lines = [`💬 <b>Заявка с сайта</b>`, "", `Имя: ${escapeHtml(lead.name)}`, `Телефон: ${escapeHtml(lead.phone)}`];
    if (lead.message) lines.push("", escapeHtml(lead.message));
    sendTelegramMessage(adminChatId, lines.join("\n"), { parseMode: "HTML" });
  }
  notifyManagersNewLead(lead);

  res.status(201).json({ message: "Заявка отправлена" });
});

// What a manager may see of a lead: the phone only once it's theirs — the
// whole point of «Беру» is that exactly one person calls the customer.
function leadForManager(lead, manager) {
  const data = lead.toObject();
  delete data.telegramAlerts;
  if (!isLeadOwner(lead, manager)) data.phone = maskPhone(data.phone);
  return data;
}

function notFound(res) {
  res.status(404);
  throw new Error("Заявка не найдена");
}

// GET /api/manager/leads  (manager) — ?status=&channel=
export const getLeads = asyncHandler(async (req, res) => {
  const { status, channel } = req.query;
  const filter = {};
  if (status) filter.status = status;
  if (channel) filter.channel = channel;
  const leads = await Lead.find(filter).sort({ createdAt: -1 }).limit(LEADS_LIST_LIMIT);
  res.json(leads.map((lead) => leadForManager(lead, req.manager)));
});

// POST /api/manager/leads/:id/claim  (manager) — «Беру»: first one wins.
export const claimLeadHandler = asyncHandler(async (req, res) => {
  const { outcome, lead } = await claimLead(req.params.id, req.manager);
  if (outcome === "not_found") notFound(res);
  if (outcome === "taken") {
    res.status(409);
    throw new Error(`Заявку уже взял(а) ${lead.assignedName || "другой менеджер"}`);
  }
  if (outcome === "closed") {
    res.status(409);
    throw new Error("Заявка уже закрыта");
  }
  if (outcome === "claimed") announceLeadClaimed(lead);
  res.json(leadForManager(lead, req.manager));
});

// POST /api/manager/leads/:id/release  (manager) — back to the shared pool;
// only by whoever holds it.
export const releaseLeadHandler = asyncHandler(async (req, res) => {
  const lead = await releaseLead(req.params.id, req.manager);
  if (!lead) {
    if (!mongoose.isValidObjectId(req.params.id) || !(await Lead.exists({ _id: req.params.id }))) notFound(res);
    res.status(403);
    throw new Error("Вернуть заявку может только тот, кто её взял");
  }
  announceLeadReleased(lead, `${req.manager.name} вернул(а) заявку — она снова свободна.`);
  res.json(leadForManager(lead, req.manager));
});

// PATCH /api/manager/leads/:id  (manager) — body: { status: "contacted" | "closed" }.
// Only the lead's owner changes its status; giving a lead back to everyone
// is /release, not a status.
export const updateLeadStatus = asyncHandler(async (req, res) => {
  const { status } = req.body;
  if (!["contacted", "closed"].includes(status)) {
    res.status(400);
    throw new Error("Некорректный статус");
  }
  if (!mongoose.isValidObjectId(req.params.id)) notFound(res);

  const lead = await Lead.findOneAndUpdate({ _id: req.params.id, assignedTo: req.manager._id }, { status }, { new: true });
  if (!lead) {
    const current = await Lead.findById(req.params.id);
    if (!current) notFound(res);
    if (current.assignedTo) {
      res.status(403);
      throw new Error(`Заявку ведёт ${current.assignedName || "другой менеджер"}`);
    }
    res.status(409);
    throw new Error("Сначала нажмите «Беру»");
  }
  res.json(leadForManager(lead, req.manager));
});

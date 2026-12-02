import asyncHandler from "express-async-handler";
import Manager from "../models/Manager.js";
import { createLinkUrl, linkManagerChat, managerBotEnabled, verifyInitData } from "../utils/managerTelegramBot.js";

// POST /api/manager/telegram/link  (manager) — a one-time t.me deep link
// (15 min) that links whichever Telegram account opens it.
export const createTelegramLink = asyncHandler(async (req, res) => {
  const url = await createLinkUrl(req.manager._id);
  if (!url) {
    res.status(503);
    throw new Error("Telegram-бот сейчас недоступен");
  }
  res.json({ url });
});

// POST /api/manager/telegram/webapp  (manager) — body: { initData }. When the
// panel runs as the bot's Mini App, Telegram's signed initData already proves
// which account it's open in, so linking needs no extra step. 400 (not 401)
// on bad data: the panel treats any 401 as "log out".
export const linkTelegramWebApp = asyncHandler(async (req, res) => {
  if (!managerBotEnabled) {
    res.status(503);
    throw new Error("Telegram-бот сейчас недоступен");
  }
  const user = verifyInitData(req.body?.initData);
  if (!user) {
    res.status(400);
    throw new Error("Некорректные данные Telegram");
  }
  await linkManagerChat(req.manager._id, user);
  const manager = await Manager.findById(req.manager._id).select("telegramChats");
  res.json({ telegramChatCount: manager?.telegramChats.length ?? 0 });
});

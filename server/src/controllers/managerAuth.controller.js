import asyncHandler from "express-async-handler";
import Manager from "../models/Manager.js";
import { generateManagerToken } from "../utils/generateManagerToken.js";
import { notifyAdminLogin } from "../utils/loginAlert.js";

// Same shape from login and /me, so the panel never has to care which one
// it got its manager from.
function serializeManager(manager) {
  return {
    id: manager._id,
    name: manager.name,
    email: manager.email,
    branch: manager.branch,
    telegramChatCount: manager.telegramChats?.length ?? 0,
  };
}

// POST /api/manager/auth/login  (manager app login)
export const managerLogin = asyncHandler(async (req, res) => {
  const { email, password } = req.body;

  const manager = await Manager.findOne({ email: String(email || "").toLowerCase() });
  if (!manager || !manager.isActive || !(await manager.comparePassword(password))) {
    res.status(401);
    throw new Error("Invalid email or password");
  }

  // notifyAdminLogin only reads .name/.email off the doc it's given, so it
  // works unchanged for a Manager — same owner-facing login-alert channel
  // admin logins already use.
  notifyAdminLogin(manager, req);

  res.json({ manager: serializeManager(manager), token: generateManagerToken(manager) });
});

// GET /api/manager/auth/me  (protected — verifies the current token)
export const managerMe = asyncHandler(async (req, res) => {
  res.json({ manager: serializeManager(req.manager) });
});

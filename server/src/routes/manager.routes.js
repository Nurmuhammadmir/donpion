import { Router } from "express";
import { protectManager } from "../middleware/managerAuth.js";
import { getFlowers } from "../controllers/flowers.controller.js";
import { getOverview } from "../controllers/warehouse.controller.js";
import { getProductsAdmin } from "../controllers/products.controller.js";
import { getOrders, createPosOrder } from "../controllers/orders.controller.js";
import { claimLeadHandler, getLeads, releaseLeadHandler, updateLeadStatus } from "../controllers/leads.controller.js";
import { createTelegramLink, linkTelegramWebApp } from "../controllers/managerTelegram.controller.js";
import {
  claimChat,
  getChat,
  getChatFile,
  getChatMessages,
  getChats,
  getChatsSummary,
  releaseChat,
  sendChatMessage,
  sendChatProduct,
} from "../controllers/telegramChats.controller.js";

// Every route here reuses an EXISTING admin controller unchanged — none of
// them read req.admin (confirmed directly against the current source), so
// delegating through a different auth middleware is safe. Branch is always
// forced from the authenticated manager's own doc, never trusted from the
// request, since Manager (unlike Admin) is always pinned to exactly one
// branch and has no "pass a different branch" use case at all.
const router = Router();

router.use(protectManager);
// Cheap, defensive-only aliasing in case a future change to createPosOrder/
// getOrders starts reading req.admin for something (e.g. an audit field) —
// not needed today, confirmed by reading both functions' current source.
router.use((req, res, next) => {
  req.admin = req.manager;
  next();
});

router.get("/stock/flowers", getFlowers);
router.get("/stock/overview", getOverview);
router.get("/products", getProductsAdmin);

router.get(
  "/orders",
  (req, res, next) => {
    req.query.branch = String(req.manager.branch);
    // Online delivery orders carry no branch (see Order.branch) — without
    // this a manager would never see them at all.
    req.query.includeUnassigned = "true";
    next();
  },
  getOrders
);

router.post(
  "/sell",
  (req, res, next) => {
    req.body.branchId = String(req.manager.branch);
    next();
  },
  createPosOrder
);

// Leads are NOT branch-scoped — one shared pool; whoever claims first owns
// it (see utils/leadClaims.js).
router.get("/leads", getLeads);
router.post("/leads/:id/claim", claimLeadHandler);
router.post("/leads/:id/release", releaseLeadHandler);
router.patch("/leads/:id", updateLeadStatus);

// The shop's Telegram chats (Telegram Business) — shared like leads, see
// utils/telegramBusiness.js. /summary before /:id, or it'd match as an id.
router.get("/chats/summary", getChatsSummary);
router.get("/chats", getChats);
router.get("/chats/:id", getChat);
router.get("/chats/:id/messages", getChatMessages);
router.get("/chats/:id/files/:messageId", getChatFile);
router.post("/chats/:id/claim", claimChat);
router.post("/chats/:id/release", releaseChat);
router.post("/chats/:id/messages", sendChatMessage);
router.post("/chats/:id/product", sendChatProduct);

router.post("/telegram/link", createTelegramLink);
router.post("/telegram/webapp", linkTelegramWebApp);

export default router;

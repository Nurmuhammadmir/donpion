// Must run before any local import — ESM evaluates imported modules before
// the rest of this file's own top-level code, so a plain `import dotenv ...`
// + later `dotenv.config()` call would leave process.env unpopulated by the
// time route/controller modules (imported below) are evaluated.
import "dotenv/config";

import path from "path";
import { fileURLToPath } from "url";
import express from "express";
import cors from "cors";
import helmet from "helmet";
import morgan from "morgan";
import cookieParser from "cookie-parser";

import connectDB from "./config/db.js";
import { notFound, errorHandler } from "./middleware/errorHandler.js";

import productRoutes from "./routes/products.routes.js";
import categoryRoutes from "./routes/categories.routes.js";
import orderRoutes from "./routes/orders.routes.js";
import authRoutes from "./routes/auth.routes.js";
import authCustomerRoutes from "./routes/authCustomer.routes.js";
import uploadRoutes from "./routes/uploads.routes.js";
import characterRoutes from "./routes/characters.routes.js";
import settingsRoutes from "./routes/settings.routes.js";
import branchRoutes from "./routes/branches.routes.js";
import addonCategoryRoutes from "./routes/addonCategories.routes.js";
import occasionRoutes from "./routes/occasions.routes.js";
import warehouseRoutes from "./routes/warehouse.routes.js";
import financeRoutes from "./routes/finance.routes.js";
import flowerRoutes from "./routes/flowers.routes.js";
import notifyRoutes from "./routes/notify.routes.js";
import clickRoutes from "./routes/click.routes.js";
import paymeRoutes, { paymeErrorHandler } from "./routes/payme.routes.js";
import customerRoutes from "./routes/customers.routes.js";
import assistantRoutes from "./routes/assistant.routes.js";
import subscriptionRoutes from "./routes/subscriptions.routes.js";
import corporateLeadRoutes from "./routes/corporateLeads.routes.js";
import adminSearchRoutes from "./routes/adminSearch.routes.js";
import leadsRoutes from "./routes/leads.routes.js";
import managerAuthRoutes from "./routes/managerAuth.routes.js";
import managerRoutes from "./routes/manager.routes.js";
import managersAdminRoutes from "./routes/managersAdmin.routes.js";
import telegramBusinessAdminRoutes from "./routes/telegramBusinessAdmin.routes.js";
import instagramRoutes from "./routes/instagram.routes.js";
// Side-effect only: starts @donpionadminbot's own long-poll loop (separate
// bot/token from utils/telegramBot.js's customer-facing one) — no routes,
// no exports anything else needs.
import "./utils/adminTelegramBot.js";
// Starts @donpionmanagerbot's long-poll loop too — explicit here even though
// the lead/order controllers also import its notify helpers.
import "./utils/managerTelegramBot.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();

// Behind nginx — without this, req.ip is nginx's own local address and
// X-Forwarded-For is ignored, which breaks the login-alert IP/location
// lookup (see utils/loginAlert.js) and any other real-client-IP use.
app.set("trust proxy", true);

// Product photos are fetched cross-origin by both the storefront (port 3000)
// and the admin panel (port 5173), so the default same-origin resource
// policy has to be relaxed for them to load at all.
app.use(helmet({ crossOriginResourcePolicy: { policy: "cross-origin" } }));
app.use(
  cors({
    origin: [process.env.CLIENT_URL, process.env.ADMIN_URL, process.env.MANAGER_URL].filter(Boolean),
    credentials: true,
  })
);
app.use(
  express.json({
    limit: "2mb",
    // Captured for Instagram webhook signature verification (HMAC over the
    // raw body — see controllers/instagram.controller.js). A Buffer
    // reference, not a copy, so this is negligible on every other request.
    verify: (req, res, buf) => {
      req.rawBody = buf;
    },
  })
);
app.use(cookieParser());
app.use(morgan("dev"));

// Uploaded product photos — filenames are unique per upload, so a long
// cache lifetime is safe and speeds up repeat visits.
app.use(
  "/uploads",
  express.static(path.join(__dirname, "../public/uploads"), {
    maxAge: "30d",
    immutable: true,
  })
);

app.get("/api/health", (req, res) => res.json({ ok: true, timestamp: new Date().toISOString() }));

app.use("/api/products", productRoutes);
app.use("/api/categories", categoryRoutes);
app.use("/api/orders", orderRoutes);
app.use("/api/auth", authRoutes);
app.use("/api/auth/customer", authCustomerRoutes);
app.use("/api/uploads", uploadRoutes);
app.use("/api/characters", characterRoutes);
app.use("/api/settings", settingsRoutes);
app.use("/api/branches", branchRoutes);
app.use("/api/addon-categories", addonCategoryRoutes);
app.use("/api/occasions", occasionRoutes);
app.use("/api/warehouse", warehouseRoutes);
app.use("/api/finance", financeRoutes);
app.use("/api/flowers", flowerRoutes);
app.use("/api/notify", notifyRoutes);
app.use("/api/payments/click", clickRoutes);
app.use("/api/payments/payme", paymeRoutes, paymeErrorHandler);
app.use("/api/customers", customerRoutes);
app.use("/api/assistant", assistantRoutes);
app.use("/api/subscriptions", subscriptionRoutes);
app.use("/api/corporate-leads", corporateLeadRoutes);
// Admin manages manager accounts here; managers themselves use /api/manager.
app.use("/api/admin/managers", managersAdminRoutes);
app.use("/api/admin/telegram-business", telegramBusinessAdminRoutes);
app.use("/api/admin", adminSearchRoutes);
app.use("/api/leads", leadsRoutes);
// /api/manager/auth must be mounted before /api/manager — that router's
// own protectManager (router.use) would otherwise intercept the login
// route itself, and a token is needed to get a token.
app.use("/api/manager/auth", managerAuthRoutes);
app.use("/api/manager", managerRoutes);
app.use("/api/instagram", instagramRoutes);

app.use(notFound);
app.use(errorHandler);

const PORT = process.env.PORT || 4000;

connectDB()
  .then(() => {
    app.listen(PORT, () => console.log(`Flower shop API running on http://localhost:${PORT}`));
  })
  .catch((err) => {
    console.error("Failed to connect to MongoDB:", err.message);
    process.exit(1);
  });

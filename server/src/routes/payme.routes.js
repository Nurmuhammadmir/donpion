import { Router } from "express";
import express from "express";
import { paymeHandler } from "../controllers/payme.controller.js";
import { PAYME_ERROR } from "../utils/payme.js";

const router = Router();

// Payme's documented example sends `Content-Type: text/json`, not the
// standard application/json the global express.json() in server.js
// matches by default — same situation as click.routes.js's urlencoded body,
// so this router parses its own body instead of relying on the global one.
router.use(express.json({ type: ["application/json", "text/json"] }));

router.post("/", paymeHandler);

// A body that isn't valid JSON is still answered in JSON-RPC with HTTP 200
// (-32700), not the global errorHandler's 400 — Payme reads any non-200 as
// a system error. (Express only treats a 4-argument function as an error
// handler, hence the unused `next`.)
router.use((err, req, res, next) => {
  res.json({ error: { code: PAYME_ERROR.PARSE_ERROR, message: { ru: "Ошибка разбора JSON", uz: "JSON tahlil xatosi", en: "Parse error" } }, id: null });
});

export default router;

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

// A body that isn't valid JSON still gets a JSON-RPC answer with HTTP 200
// (-32700) instead of the global errorHandler's status — Payme reads any
// non-200 as a system error. server.js mounts this on the same path right
// after the router, which is what lets it also catch the global
// express.json()'s failures: that parser runs before the router is ever
// reached. (Express only treats a 4-argument function as an error
// handler, hence the unused `next`.)
export function paymeErrorHandler(err, req, res, next) {
  const parseFailed = err.type === "entity.parse.failed";
  const message = parseFailed
    ? { ru: "Ошибка разбора JSON", uz: "JSON tahlil xatosi", en: "Parse error" }
    : { ru: "Системная ошибка", uz: "Tizim xatosi", en: "System error" };
  res.json({ error: { code: parseFailed ? PAYME_ERROR.PARSE_ERROR : PAYME_ERROR.SYSTEM_ERROR, message }, id: null });
}

export default router;

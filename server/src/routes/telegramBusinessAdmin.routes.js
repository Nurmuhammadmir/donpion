import { Router } from "express";
import { protectAdmin } from "../middleware/auth.js";
import { approveConnection, getTelegramBusiness, rejectConnection } from "../controllers/telegramBusinessAdmin.controller.js";

const router = Router();

router.use(protectAdmin);
router.get("/", getTelegramBusiness);
router.post("/:id/approve", approveConnection);
router.post("/:id/reject", rejectConnection);

export default router;

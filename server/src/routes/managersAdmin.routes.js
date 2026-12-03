import { Router } from "express";
import { protectAdmin } from "../middleware/auth.js";
import { createManager, deleteManager, listManagers, updateManager } from "../controllers/managersAdmin.controller.js";

// Admin-side management of manager accounts — not to be confused with
// manager.routes.js, which is what managers themselves call.
const router = Router();

router.use(protectAdmin);
router.get("/", listManagers);
router.post("/", createManager);
router.patch("/:id", updateManager);
router.delete("/:id", deleteManager);

export default router;

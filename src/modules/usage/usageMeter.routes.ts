// src/modules/usage/usageMeter.routes.ts
import { Router } from "express";
import { usageMeterController } from "./usageMeter.controller";
import { requireAuth } from "../../middlewares/auth.middleware";
import { requireRole } from "../../middlewares/role.middleware";

// Mounted at /api/usage
const router = Router();
router.get("/me", requireAuth, usageMeterController.getMine);
export default router;

// Mounted at /api/admin/usage
export const adminUsageRoutes = Router();
adminUsageRoutes.use(requireAuth, requireRole("admin"));

// ⭐ List first, then per-user
adminUsageRoutes.get("/", usageMeterController.listAllUsageHandler);
adminUsageRoutes.get("/:userId", usageMeterController.getUserUsage);
adminUsageRoutes.post("/:userId/adjust", usageMeterController.adminAdjust);
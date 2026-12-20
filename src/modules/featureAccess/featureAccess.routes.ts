// src/modules/featureAccess/featureAccess.routes.ts
import { Router } from "express";
import { featureAccessController } from "./featureAccess.controller";
import { requireAuth } from "../../middlewares/auth.middleware";
import { requireRole } from "../../middlewares/role.middleware";

// Mounted at /api/features
const router = Router();
router.get("/me", requireAuth, featureAccessController.getMine);
export default router;

// Mounted at /api/admin/feature-access
export const adminFeatureAccessRoutes = Router();
adminFeatureAccessRoutes.use(requireAuth, requireRole("admin"));
adminFeatureAccessRoutes.get("/resolve/:userId", featureAccessController.resolveForUser);
adminFeatureAccessRoutes.post("/invalidate/:userId", featureAccessController.invalidateUser);
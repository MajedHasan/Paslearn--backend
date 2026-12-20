// src/modules/feature/featureDefinition.routes.ts
import { Router } from "express";
import * as controller from "./featureDefinition.controller";
import { requireAuth } from "../../middlewares/auth.middleware";
import { requireRole } from "../../middlewares/role.middleware";

const router = Router();
router.use(requireAuth, requireRole("admin"));

router.post("/", controller.createFeatureController);
router.get("/", controller.listFeaturesController);
router.get("/:id", controller.getFeatureController);
router.patch("/:id", controller.updateFeatureController);
router.patch("/:id/toggle", controller.toggleFeatureController);
router.delete("/:id", controller.deleteFeatureController);

export default router;
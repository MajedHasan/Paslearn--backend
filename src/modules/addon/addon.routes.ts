// src/modules/addon/addon.routes.ts
import { Router } from "express";
import * as controller from "./addon.controller";
import { addonCheckoutController } from "./addonCheckout.controller";
import { requireAuth } from "../../middlewares/auth.middleware";
import { requireRole } from "../../middlewares/role.middleware";

// ── Admin (mounted at /api/admin/addons) ──
export const adminAddonRoutes = Router();
adminAddonRoutes.use(requireAuth, requireRole("admin"));
adminAddonRoutes.post("/", controller.createAddonController);
adminAddonRoutes.get("/", controller.getAllAddonsController);
adminAddonRoutes.get("/:id", controller.getAddonByIdController);
adminAddonRoutes.patch("/:id", controller.updateAddonController);
adminAddonRoutes.patch("/:id/toggle", controller.toggleAddonController);
adminAddonRoutes.delete("/:id", controller.deleteAddonController);

// ── Public/Teacher (mounted at /api/addons) ──
const router = Router();

router.get("/slug/:slug", controller.getAddonBySlugController);

router.use(requireAuth);

router.get("/", controller.listPublicAddonsController);
router.get("/my", controller.getMyAddonPurchasesController);

// ⭐ Marketplace checkout
router.post("/purchases/verify", addonCheckoutController.verify);
router.post("/:id/checkout", addonCheckoutController.checkout);

// Cancel a purchase
router.patch("/my/:id/cancel", controller.cancelMyPurchaseController);

export default router;
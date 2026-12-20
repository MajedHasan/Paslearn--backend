// src/modules/subscription/subscription.routes.ts
import { Router } from "express";
import {
  createSubscriptionController,
  getAllSubscriptionsController,
  getUserSubscriptionsController,
  getSubscriptionByIdController,
  updateSubscriptionController,
  cancelSubscriptionController,
  getActiveSubscriptionController,
  uncancelSubscriptionController,
  changePlanController,
  reactivateSubscriptionController,
  forceExpireController,
  checkoutController,
  listMyInvoicesController,
  downloadInvoiceController,
  previewPlanChangeController,
  listPaymentMethodsController,
  createPortalSessionController,
  verifySubscriptionController,
  cancelScheduledDowngradeController,
} from "./subscription.controller";
import { subscriptionAdminOpsController } from "./subscriptionAdminOps.controller";
import { subscriptionAdminController } from "./subscriptionAdmin.controller";
import { requireAuth } from "../../middlewares/auth.middleware";
import { requireRole } from "../../middlewares/role.middleware";

const router = Router();

// ═══════ Admin routes (must be first) ═══════
router.get("/admin/invoices/:invoiceId/pdf", requireAuth, requireRole("admin"), downloadInvoiceController);
router.post("/admin/invoices/:invoiceId/refund", requireAuth, requireRole("admin"), subscriptionAdminOpsController.refund);
router.get("/admin/invoices/:invoiceId/refund-debug", requireAuth, requireRole("admin"), subscriptionAdminOpsController.diagnoseRefund);
router.get("/admin/:id/refundable-addons", requireAuth, requireRole("admin"), subscriptionAdminOpsController.refundableAddons);
router.post("/admin/bulk", requireAuth, requireRole("admin"), subscriptionAdminOpsController.bulk);
router.get("/admin/list", requireAuth, requireRole("admin"), subscriptionAdminController.list);
router.get("/admin/:id/detail", requireAuth, requireRole("admin"), subscriptionAdminController.detail);
router.post("/admin/:id/retry-payment", requireAuth, requireRole("admin"), subscriptionAdminOpsController.retry);
router.post("/admin/:id/extend-grace", requireAuth, requireRole("admin"), subscriptionAdminOpsController.extendGrace);
router.post("/admin/:id/force-expire", requireAuth, requireRole("admin"), forceExpireController);
router.patch("/admin/:id", requireAuth, requireRole("admin"), updateSubscriptionController);
router.get("/admin/:id", requireAuth, requireRole("admin"), getSubscriptionByIdController);
router.get("/admin", requireAuth, requireRole("admin"), getAllSubscriptionsController);

// ═══════ User routes ═══════
router.post("/checkout", requireAuth, checkoutController);
router.get("/my", requireAuth, getUserSubscriptionsController);
router.get("/my/invoices", requireAuth, listMyInvoicesController);
router.get("/active", requireAuth, getActiveSubscriptionController);
router.get("/invoices/:invoiceId/pdf", requireAuth, downloadInvoiceController);

router.post("/", requireAuth, createSubscriptionController);
router.patch("/:id/cancel", requireAuth, cancelSubscriptionController);
router.patch("/:id/uncancel", requireAuth, uncancelSubscriptionController);
router.patch("/:id/change-plan", requireAuth, changePlanController);
router.post("/:id/cancel-pending-change", requireAuth, cancelScheduledDowngradeController);
router.patch("/:id/reactivate", requireAuth, reactivateSubscriptionController);
router.post("/:id/preview-change", requireAuth, previewPlanChangeController);
router.post("/:id/verify", requireAuth, verifySubscriptionController);

// ═══════ Payment methods + portal ═══════
router.get("/payment-methods", requireAuth, listPaymentMethodsController);
router.post("/billing-portal", requireAuth, createPortalSessionController);

export default router;
// src/modules/subscription/subscription.controller.ts
import { Request, Response, NextFunction } from "express";
import {
  createSubscription,
  getAllSubscriptions,
  getUserSubscriptions,
  getSubscriptionById,
  updateSubscription,
  cancelSubscription,
  getActiveSubscription,
  requestCancellation,
  uncancelSubscription,
  changePlan,
  reactivateSubscription,
  forceExpire,
  previewPlanChange,
  cancelScheduledDowngrade,
} from "./subscription.service";
import {
  createStripeCheckout,
  cancelStripeAtPeriodEnd,
  uncancelStripe,
  cancelStripeNow,
  listStripePaymentMethods,
  createStripePortalSession,
  releaseStripeSchedule,
} from "./subscriptionCheckout.service";
import { listUserInvoices as listUserInvoicesService } from "./subscriptionInvoice.service";
import { generateInvoicePdf } from "./invoicePdf.service";
import { createPayPalCheckout } from "./paypalCheckout.service";
import { verifyStripeSubscription } from "./subscriptionVerify.service";

export async function createSubscriptionController(req: Request, res: Response, next: NextFunction) {
  try {
    const userId = (req as any).user.sub;
    const { planId, billingCycle, startDate, endDate } = req.body;
    const subscription = await createSubscription(
      userId,
      planId,
      billingCycle,
      startDate ? new Date(startDate) : undefined,
      endDate ? new Date(endDate) : undefined
    );
    res.status(201).json({ success: true, message: "Subscription created", data: subscription });
  } catch (e) { next(e); }
}

export async function getAllSubscriptionsController(req: Request, res: Response, next: NextFunction) {
  try {
    const subs = await getAllSubscriptions(req.query as Record<string, any>);
    res.json({ success: true, data: subs });
  } catch (e) { next(e); }
}

export async function getUserSubscriptionsController(req: Request, res: Response, next: NextFunction) {
  try {
    const userId = (req as any).user.sub;
    const subs = await getUserSubscriptions(userId);
    res.json({ success: true, data: subs });
  } catch (e) { next(e); }
}

export async function getSubscriptionByIdController(req: Request, res: Response, next: NextFunction) {
  try {
    const sub = await getSubscriptionById(req.params.id);
    if (!sub) return res.status(404).json({ success: false, message: "Subscription not found" });
    res.json({ success: true, data: sub });
  } catch (e) { next(e); }
}

export async function updateSubscriptionController(req: Request, res: Response, next: NextFunction) {
  try {
    const sub = await updateSubscription(req.params.id, req.body);
    if (!sub) return res.status(404).json({ success: false, message: "Subscription not found" });
    res.json({ success: true, message: "Subscription updated", data: sub });
  } catch (e) { next(e); }
}

export async function cancelSubscriptionController(req: Request, res: Response, next: NextFunction) {
  try {
    const user = (req as any).user;
    const isAdmin = user.role === "admin";
    const sub = await requestCancellation(req.params.id, user.sub, isAdmin);

    if ((sub as any).stripeSubscriptionId) {
      await releaseStripeSchedule((sub as any).stripeSubscriptionId).catch((err) => {
        console.error("[stripe] release schedule failed:", err?.message);
      });
      await cancelStripeAtPeriodEnd((sub as any).stripeSubscriptionId).catch((err) => {
        console.error("[stripe] cancel failed:", err?.message);
      });
    }

    res.json({ success: true, message: "Subscription scheduled for cancellation at period end", data: sub });
  } catch (e) { next(e); }
}

export async function getActiveSubscriptionController(req: Request, res: Response, next: NextFunction) {
  try {
    const userId = (req as any).user.sub;
    const sub = await getActiveSubscription(userId);
    res.json({ success: true, data: sub });
  } catch (e) { next(e); }
}

export async function uncancelSubscriptionController(req: Request, res: Response, next: NextFunction) {
  try {
    const userId = (req as any).user.sub;
    const sub = await uncancelSubscription(req.params.id, userId);

    if ((sub as any).stripeSubscriptionId) {
      await uncancelStripe((sub as any).stripeSubscriptionId).catch((err) => {
        console.error("[stripe] uncancel failed:", err?.message);
      });
    }

    res.json({ success: true, message: "Cancellation undone", data: sub });
  } catch (e) { next(e); }
}

export async function changePlanController(req: Request, res: Response, next: NextFunction) {
  try {
    const userId = (req as any).user.sub;
    const { planId } = req.body;
    if (!planId) return res.status(400).json({ success: false, message: "planId required" });

    const { subscription, scheduled, effectiveAt } = await changePlan(req.params.id, userId, planId);

    return res.json({
      success: true,
      message: scheduled
        ? "Downgrade scheduled for the end of your billing period"
        : "Plan changed",
      data: { subscription, scheduled, effectiveAt },
    });
  } catch (e) { next(e); }
}

export async function cancelScheduledDowngradeController(req: Request, res: Response, next: NextFunction) {
  try {
    const userId = (req as any).user.sub;
    const sub = await cancelScheduledDowngrade(req.params.id, userId);
    res.json({ success: true, message: "Scheduled plan change cancelled", data: sub });
  } catch (e) { next(e); }
}

export async function reactivateSubscriptionController(req: Request, res: Response, next: NextFunction) {
  try {
    const userId = (req as any).user.sub;
    const sub = await reactivateSubscription(req.params.id, userId);
    res.json({ success: true, message: "Subscription reactivated", data: sub });
  } catch (e) { next(e); }
}

export async function forceExpireController(req: Request, res: Response, next: NextFunction) {
  try {
    const reason = req.body?.reason || "admin_expired";
    const sub = await forceExpire(req.params.id, reason);

    if ((sub as any).stripeSubscriptionId) {
      await cancelStripeNow((sub as any).stripeSubscriptionId).catch((err) => {
        console.error("[stripe] force-cancel failed:", err?.message);
      });
    }

    res.json({ success: true, message: "Subscription expired", data: sub });
  } catch (e) { next(e); }
}

// ⭐ Checkout — now accepts affiliateCode from body
export async function checkoutController(req: Request, res: Response, next: NextFunction) {
  try {
    const userId = (req as any).user.sub;
    const { planId, provider, returnUrl, cancelUrl, affiliateCode } = req.body;

    if (!planId) return res.status(400).json({ success: false, message: "planId required" });

    if (provider === "paypal") {
      const result = await createPayPalCheckout({
        userId,
        planId,
        returnUrl: returnUrl || `${process.env.FRONTEND_URL}/teacher/subscription?success=1`,
        cancelUrl: cancelUrl || `${process.env.FRONTEND_URL}/teacher/subscription/plans`,
      });
      return res.json({ success: true, data: result });
    }

    const result = await createStripeCheckout({
      userId,
      planId,
      affiliateCode: typeof affiliateCode === "string" ? affiliateCode : undefined,
    });
    res.json({ success: true, data: result });
  } catch (e) { next(e); }
}

export async function listMyInvoicesController(req: Request, res: Response, next: NextFunction) {
  try {
    const userId = (req as any).user.sub;
    const page = parseInt(req.query.page as string) || 1;
    const limit = parseInt(req.query.limit as string) || 20;
    const result = await listUserInvoicesService(userId, { page, limit });
    res.json({ success: true, ...result });
  } catch (e) { next(e); }
}

export async function previewPlanChangeController(req: Request, res: Response, next: NextFunction) {
  try {
    const userId = (req as any).user.sub;
    const { planId } = req.body;
    if (!planId) return res.status(400).json({ success: false, message: "planId required" });
    const data = await previewPlanChange(req.params.id, userId, planId);
    res.json({ success: true, data });
  } catch (e) { next(e); }
}

export async function downloadInvoiceController(req: Request, res: Response, next: NextFunction) {
  try {
    const user = (req as any).user;
    const isAdmin = user.role === "admin";
    const { buffer, filename } = await generateInvoicePdf({
      invoiceId: req.params.invoiceId,
      userId: user.sub,
      isAdmin,
    });
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `inline; filename="${filename}"`);
    res.setHeader("Content-Length", String(buffer.length));
    res.send(buffer);
  } catch (e) { next(e); }
}

export async function listPaymentMethodsController(req: Request, res: Response, next: NextFunction) {
  try {
    const userId = (req as any).user.sub;
    const methods = await listStripePaymentMethods(userId);
    res.json({ success: true, data: methods });
  } catch (e) { next(e); }
}

export async function createPortalSessionController(req: Request, res: Response, next: NextFunction) {
  try {
    const userId = (req as any).user.sub;
    const returnUrl =
      req.body?.returnUrl ||
      `${process.env.FRONTEND_URL || "http://localhost:3000"}/teacher/billing-payments`;
    const url = await createStripePortalSession(userId, returnUrl);
    res.json({ success: true, data: { url } });
  } catch (e) { next(e); }
}

export async function verifySubscriptionController(req: Request, res: Response, next: NextFunction) {
  try {
    const userId = (req as any).user.sub;
    const result = await verifyStripeSubscription(req.params.id, userId);
    res.json({ success: true, data: result });
  } catch (e) { next(e); }
}
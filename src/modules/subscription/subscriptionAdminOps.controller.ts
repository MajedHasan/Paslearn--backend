// src/modules/subscription/subscriptionAdminOps.controller.ts
import { Request, Response, NextFunction } from "express";
import {
  refundInvoice,
  retrySubscriptionPayment,
  extendGracePeriod,
  bulkAction,
  diagnoseRefundTarget,
  getRefundableAddonsForSubscription,
} from "./subscriptionAdminOps.service";
import { AppError } from "../../utils/appError";

export const subscriptionAdminOpsController = {
  async refund(req: Request, res: Response, next: NextFunction) {
    try {
      const adminId = (req as any).user.sub;
      const data = await refundInvoice({
        invoiceId: req.params.invoiceId,
        adminId,
        amount: req.body.amount,
        reason: req.body.reason,
        cancelSubscription: !!req.body.cancelSubscription,
        refundAddons: !!req.body.refundAddons,
        paymentIntentId: req.body.paymentIntentId,
        chargeId: req.body.chargeId,
      });
      res.json({ success: true, data });
    } catch (e) { next(e); }
  },

  async diagnoseRefund(req: Request, res: Response, next: NextFunction) {
    try {
      const data = await diagnoseRefundTarget(req.params.invoiceId);
      res.json({ success: true, data });
    } catch (e) { next(e); }
  },

  async refundableAddons(req: Request, res: Response, next: NextFunction) {
    try {
      const data = await getRefundableAddonsForSubscription(req.params.id);
      res.json({ success: true, data });
    } catch (e) { next(e); }
  },

  async retry(req: Request, res: Response, next: NextFunction) {
    try {
      const data = await retrySubscriptionPayment(req.params.id);
      res.json({ success: true, data });
    } catch (e) { next(e); }
  },

  async extendGrace(req: Request, res: Response, next: NextFunction) {
    try {
      const days = Number(req.body.days);
      if (!days || isNaN(days)) throw new AppError("days is required", 400);
      const data = await extendGracePeriod(req.params.id, days);
      res.json({ success: true, data });
    } catch (e) { next(e); }
  },

  async bulk(req: Request, res: Response, next: NextFunction) {
    try {
      const adminId = (req as any).user.sub;
      const { ids, action, reason } = req.body;
      const data = await bulkAction({ ids, action, reason, adminId });
      res.json({ success: true, data });
    } catch (e) { next(e); }
  },
};
// src/modules/addon/addonCheckout.controller.ts
import { Request, Response, NextFunction } from "express";
import {
  createAddonPaymentIntent,
  verifyAddonPayment,
} from "./addonCheckout.service";
import { AppError } from "../../utils/appError";

export const addonCheckoutController = {
  async checkout(req: Request, res: Response, next: NextFunction) {
    try {
      const userId = (req as any).user.sub;
      const data = await createAddonPaymentIntent({
        userId,
        addonId: req.params.id,
      });
      res.json({ success: true, data });
    } catch (e) { next(e); }
  },

  async verify(req: Request, res: Response, next: NextFunction) {
    try {
      const userId = (req as any).user.sub;
      const { paymentIntentId } = req.body;
      if (!paymentIntentId) throw new AppError("paymentIntentId required", 400);

      const result = await verifyAddonPayment({ userId, paymentIntentId });
      res.json({ success: true, data: result });
    } catch (e) { next(e); }
  },
};
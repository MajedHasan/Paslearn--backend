// src/modules/subscription/subscriptionAdmin.controller.ts
import { Request, Response, NextFunction } from "express";
import {
  adminListSubscriptions,
  adminGetSubscriptionDetail,
} from "./subscription.service";
import { AppError } from "../../utils/appError";
import mongoose from "mongoose";

export const subscriptionAdminController = {
  async list(req: Request, res: Response, next: NextFunction) {
    try {
      const result = await adminListSubscriptions({
        status: req.query.status as string | undefined,
        search: req.query.search as string | undefined,
        planId: req.query.planId as string | undefined,
        page: parseInt(req.query.page as string) || 1,
        limit: parseInt(req.query.limit as string) || 20,
      });
      res.json({ success: true, ...result });
    } catch (e) { next(e); }
  },

  async detail(req: Request, res: Response, next: NextFunction) {
    try {
      if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
        throw new AppError("Invalid subscription ID", 400);
      }
      const result = await adminGetSubscriptionDetail(req.params.id);
      res.json({ success: true, data: result });
    } catch (e) { next(e); }
  },
};
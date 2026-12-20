// src/modules/usage/usageMeter.controller.ts
import { Request, Response, NextFunction } from "express";
import * as service from "./usageMeter.service";
import { getCachedFeatures } from "../featureAccess/featureCache";

export const usageMeterController = {
  async getMine(req: Request, res: Response, next: NextFunction) {
    try {
      const userId = (req as any).user.sub;
      const meters = await service.listUserUsage(userId);
      const features = await getCachedFeatures(userId);

      const consumableKeys = Object.entries(features.values)
        .filter(([, v]) => v.source !== "default" && typeof v.value === "number")
        .map(([k]) => k);

      res.json({
        success: true,
        data: {
          period: service.currentPeriod(),
          meters,
          consumableKeys,
        },
      });
    } catch (e) { next(e); }
  },

  async getUserUsage(req: Request, res: Response, next: NextFunction) {
    try {
      const meters = await service.listUserUsage(req.params.userId);
      res.json({
        success: true,
        data: {
          period: service.currentPeriod(),
          meters,
        },
      });
    } catch (e) { next(e); }
  },

  async adminAdjust(req: Request, res: Response, next: NextFunction) {
    try {
      const { featureKey, used } = req.body;
      if (!featureKey || typeof used !== "number") {
        return res.status(400).json({ success: false, message: "featureKey and used required" });
      }
      const meter = await service.adminSetUsed(req.params.userId, featureKey, used);
      res.json({ success: true, message: "Usage updated", data: meter });
    } catch (e) { next(e); }
  },

  // ⭐ NEW — admin list of all users with usage
  async listAllUsageHandler(req: Request, res: Response, next: NextFunction) {
    try {
      const result = await service.listAllUsage({
        featureKey: req.query.featureKey as string | undefined,
        search: req.query.search as string | undefined,
        page: parseInt(req.query.page as string) || 1,
        limit: parseInt(req.query.limit as string) || 20,
      });
      res.json({ success: true, ...result });
    } catch (e) { next(e); }
  },
};
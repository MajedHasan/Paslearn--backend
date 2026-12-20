// src/modules/revenue/revenue.controller.ts
import { Request, Response, NextFunction } from "express";
import { revenueService } from "./revenue.service";

export const revenueController = {
  async summary(_req: Request, res: Response, next: NextFunction) {
    try {
      const data = await revenueService.getSummary();
      res.json({ success: true, data });
    } catch (e) { next(e); }
  },

  async timeseries(req: Request, res: Response, next: NextFunction) {
    try {
      const days = Math.max(1, Math.min(365, parseInt(req.query.days as string) || 30));
      const data = await revenueService.getTimeseries(days);
      res.json({ success: true, data });
    } catch (e) { next(e); }
  },

  async byPlan(_req: Request, res: Response, next: NextFunction) {
    try {
      const data = await revenueService.getByPlan();
      res.json({ success: true, data });
    } catch (e) { next(e); }
  },

  async byAddon(_req: Request, res: Response, next: NextFunction) {
    try {
      const data = await revenueService.getByAddon();
      res.json({ success: true, data });
    } catch (e) { next(e); }
  },

  async recentTransactions(req: Request, res: Response, next: NextFunction) {
    try {
      const limit = Math.max(1, Math.min(100, parseInt(req.query.limit as string) || 20));
      const data = await revenueService.getRecentTransactions(limit);
      res.json({ success: true, data });
    } catch (e) { next(e); }
  },

  async topSubscribers(req: Request, res: Response, next: NextFunction) {
    try {
      const limit = Math.max(1, Math.min(50, parseInt(req.query.limit as string) || 10));
      const data = await revenueService.getTopSubscribers(limit);
      res.json({ success: true, data });
    } catch (e) { next(e); }
  },
};
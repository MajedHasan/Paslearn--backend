// src/modules/revenue/revenue.routes.ts
import { Router } from "express";
import { revenueController } from "./revenue.controller";
import { requireAuth } from "../../middlewares/auth.middleware";
import { requireRole } from "../../middlewares/role.middleware";

const router = Router();
router.use(requireAuth, requireRole("admin"));

router.get("/summary", revenueController.summary);
router.get("/timeseries", revenueController.timeseries);
router.get("/by-plan", revenueController.byPlan);
router.get("/by-addon", revenueController.byAddon);
router.get("/recent-transactions", revenueController.recentTransactions);
router.get("/top-subscribers", revenueController.topSubscribers);

export default router;
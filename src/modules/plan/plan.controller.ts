// src/modules/plan/plan.controller.ts
import { Request, Response, NextFunction } from "express";
import * as service from "./plan.service";
import { AppError } from "../../utils/appError";

export async function createPlanController(req: Request, res: Response, next: NextFunction) {
  try {
    const plan = await service.createPlan(req.body);
    res.status(201).json({ success: true, message: "Plan created", data: plan });
  } catch (e: any) {
    if (e?.message?.includes("already exists")) {
      return res.status(409).json({ success: false, message: e.message });
    }
    next(e);
  }
}

export async function getAllPlansController(req: Request, res: Response, next: NextFunction) {
  try {
    const plans = await service.getAllPlans(req.query as Record<string, any>);
    res.json({ success: true, data: plans });
  } catch (e) { next(e); }
}

export async function getActivePlansController(req: Request, res: Response, next: NextFunction) {
  try {
    const plans = await service.getActivePlans(req.query.role as string | undefined);
    res.json({ success: true, data: plans });
  } catch (e) { next(e); }
}

export async function getPlanByIdController(req: Request, res: Response, next: NextFunction) {
  try {
    const plan = await service.getPlanById(req.params.id);
    if (!plan) return res.status(404).json({ success: false, message: "Plan not found" });
    res.json({ success: true, data: plan });
  } catch (e) { next(e); }
}

export async function getPlanBySlugController(req: Request, res: Response, next: NextFunction) {
  try {
    const plan = await service.getPlanBySlug(req.params.slug);
    if (!plan) return res.status(404).json({ success: false, message: "Plan not found" });
    res.json({ success: true, data: plan });
  } catch (e) { next(e); }
}

export async function updatePlanController(req: Request, res: Response, next: NextFunction) {
  try {
    const plan = await service.updatePlan(req.params.id, req.body);
    if (!plan) return res.status(404).json({ success: false, message: "Plan not found" });
    res.json({ success: true, message: "Plan updated", data: plan });
  } catch (e: any) {
    if (e instanceof AppError) {
      return res.status(e.statusCode).json({ success: false, message: e.message });
    }
    if (e?.message?.includes("already exists")) {
      return res.status(409).json({ success: false, message: e.message });
    }
    next(e);
  }
}

export async function deletePlanController(req: Request, res: Response, next: NextFunction) {
  try {
    const plan = await service.deletePlan(req.params.id);
    if (!plan) return res.status(404).json({ success: false, message: "Plan not found" });
    res.json({ success: true, message: "Plan deleted" });
  } catch (e: any) {
    if (e instanceof AppError) {
      return res.status(e.statusCode).json({ success: false, message: e.message });
    }
    next(e);
  }
}

export async function togglePlanActiveController(req: Request, res: Response, next: NextFunction) {
  try {
    const plan = await service.togglePlanActive(req.params.id);
    res.json({
      success: true,
      message: `Plan ${(plan as any).isActive ? "activated" : "deactivated"}`,
      data: plan,
    });
  } catch (e) { next(e); }
}

// Append to the end of plan.controller.ts
export async function getFeaturesRegistryController(req: Request, res: Response, next: NextFunction) {
  try {
    // Lazy import to avoid circular deps
    const FeatureDefinitionModel = (await import("../feature/featureDefinition.model")).default;
    const docs = await FeatureDefinitionModel.find({ isActive: true })
      .select("key label description type defaultValue unit category sortOrder")
      .sort({ category: 1, sortOrder: 1, label: 1 })
      .lean();
    res.json({ success: true, data: docs });
  } catch (e) { next(e); }
}
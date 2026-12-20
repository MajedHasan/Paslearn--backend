// src/modules/feature/featureDefinition.controller.ts
import { Request, Response, NextFunction } from "express";
import * as service from "./featureDefinition.service";

export async function createFeatureController(req: Request, res: Response, next: NextFunction) {
  try {
    const doc = await service.createFeature(req.body);
    res.status(201).json({ success: true, message: "Feature created", data: doc });
  } catch (e: any) {
    if (e?.message?.includes("already exists")) {
      return res.status(409).json({ success: false, message: e.message });
    }
    next(e);
  }
}

export async function listFeaturesController(req: Request, res: Response, next: NextFunction) {
  try {
    const docs = await service.listFeatures(req.query as Record<string, any>);
    res.json({ success: true, data: docs });
  } catch (e) { next(e); }
}

export async function getFeatureController(req: Request, res: Response, next: NextFunction) {
  try {
    const doc = await service.getFeature(req.params.id);
    if (!doc) return res.status(404).json({ success: false, message: "Feature not found" });
    res.json({ success: true, data: doc });
  } catch (e) { next(e); }
}

export async function updateFeatureController(req: Request, res: Response, next: NextFunction) {
  try {
    const doc = await service.updateFeature(req.params.id, req.body);
    if (!doc) return res.status(404).json({ success: false, message: "Feature not found" });
    res.json({ success: true, message: "Feature updated", data: doc });
  } catch (e: any) {
    if (e?.message?.includes("Cannot") || e?.message?.includes("already")) {
      return res.status(400).json({ success: false, message: e.message });
    }
    next(e);
  }
}

export async function deleteFeatureController(req: Request, res: Response, next: NextFunction) {
  try {
    const doc = await service.deleteFeature(req.params.id);
    if (!doc) return res.status(404).json({ success: false, message: "Feature not found" });
    res.json({ success: true, message: "Feature deleted" });
  } catch (e: any) {
    if (e?.message?.includes("Protected")) {
      return res.status(400).json({ success: false, message: e.message });
    }
    next(e);
  }
}

export async function toggleFeatureController(req: Request, res: Response, next: NextFunction) {
  try {
    const doc = await service.toggleFeature(req.params.id);
    res.json({ success: true, message: `Feature ${(doc as any).isActive ? "activated" : "deactivated"}`, data: doc });
  } catch (e) { next(e); }
}
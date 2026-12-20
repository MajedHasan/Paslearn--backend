// src/modules/addon/addon.controller.ts
import { Request, Response, NextFunction } from "express";
import * as addonService from "./addon.service";
import * as purchaseService from "./addonPurchase.service";

// ── Admin ─────────────────────────────
export async function createAddonController(req: Request, res: Response, next: NextFunction) {
  try {
    const doc = await addonService.createAddon(req.body);
    res.status(201).json({ success: true, message: "Addon created", data: doc });
  } catch (e: any) {
    if (e?.message?.includes("already exists")) {
      return res.status(409).json({ success: false, message: e.message });
    }
    next(e);
  }
}

export async function getAllAddonsController(req: Request, res: Response, next: NextFunction) {
  try {
    const docs = await addonService.getAllAddons(req.query as Record<string, any>);
    res.json({ success: true, data: docs });
  } catch (e) { next(e); }
}

export async function getAddonByIdController(req: Request, res: Response, next: NextFunction) {
  try {
    const doc = await addonService.getAddonById(req.params.id);
    if (!doc) return res.status(404).json({ success: false, message: "Addon not found" });
    res.json({ success: true, data: doc });
  } catch (e) { next(e); }
}

export async function updateAddonController(req: Request, res: Response, next: NextFunction) {
  try {
    const doc = await addonService.updateAddon(req.params.id, req.body);
    if (!doc) return res.status(404).json({ success: false, message: "Addon not found" });
    res.json({ success: true, message: "Addon updated", data: doc });
  } catch (e) { next(e); }
}

export async function deleteAddonController(req: Request, res: Response, next: NextFunction) {
  try {
    const doc = await addonService.deleteAddon(req.params.id);
    if (!doc) return res.status(404).json({ success: false, message: "Addon not found" });
    res.json({ success: true, message: "Addon deleted" });
  } catch (e) { next(e); }
}

export async function toggleAddonController(req: Request, res: Response, next: NextFunction) {
  try {
    const doc = await addonService.toggleAddonActive(req.params.id);
    res.json({ success: true, message: `Addon ${(doc as any).isActive ? "activated" : "deactivated"}`, data: doc });
  } catch (e) { next(e); }
}

// ── Public / Teacher ──────────────────
export async function listPublicAddonsController(req: Request, res: Response, next: NextFunction) {
  try {
    const role = (req as any).user?.role || "teacher";
    const docs = await addonService.getActiveAddons(role);
    res.json({ success: true, data: docs });
  } catch (e) { next(e); }
}

export async function getAddonBySlugController(req: Request, res: Response, next: NextFunction) {
  try {
    const doc = await addonService.getAddonBySlug(req.params.slug);
    if (!doc || !(doc as any).isActive) {
      return res.status(404).json({ success: false, message: "Addon not found" });
    }
    res.json({ success: true, data: doc });
  } catch (e) { next(e); }
}

export async function getMyAddonPurchasesController(req: Request, res: Response, next: NextFunction) {
  try {
    const userId = (req as any).user.sub;
    const docs = await purchaseService.listUserAddonPurchases(userId);
    res.json({ success: true, data: docs });
  } catch (e) { next(e); }
}

export async function cancelMyPurchaseController(req: Request, res: Response, next: NextFunction) {
  try {
    const userId = (req as any).user.sub;
    const purchase = await purchaseService.cancelPurchase(req.params.id, userId);
    res.json({ success: true, message: "Purchase canceled", data: purchase });
  } catch (e) { next(e); }
}
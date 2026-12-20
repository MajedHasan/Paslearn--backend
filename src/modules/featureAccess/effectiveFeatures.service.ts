// src/modules/featureAccess/effectiveFeatures.service.ts
import FeatureDefinitionModel from "../feature/featureDefinition.model";
import SubscriptionModel from "../subscription/subscription.model";
import { AddonPurchaseModel } from "../addon/addon.model";
import TeacherProfileModel from "../teacher/teacherProfile/teacherProfile.model";
import UserModel from "../../models/user.model";

export interface FeatureValueEntry {
  value: boolean | number | string;
  source: "default" | "plan" | "addon" | "override" | "admin";
}

export interface EffectiveFeatures {
  plan: { _id: string; name: string; slug: string } | null;
  addons: Array<{ _id: string; name: string; purchaseCount: number }>;
  values: Record<string, FeatureValueEntry>;
  raw: Record<string, boolean | number | string>;
}

export async function getEffectiveFeatures(userId: string): Promise<EffectiveFeatures> {
  const now = new Date();

  const [registry, subscription, addonPurchases, teacherProfile, user] = await Promise.all([
    FeatureDefinitionModel.find({ isActive: true }).lean(),
    SubscriptionModel.findOne({
      user: userId,
      $or: [
        { status: { $in: ["trialing", "active", "past_due"] } },
        { status: "canceled", currentPeriodEnd: { $gt: now } },
      ],
    })
      .populate("plan")
      .lean(),
    AddonPurchaseModel.find({
      user: userId,
      status: "active",
      $or: [
        { endDate: { $exists: false } },
        { endDate: null },
        { endDate: { $gt: now } },
      ],
    })
      .populate("addon")
      .lean(),
    TeacherProfileModel.findOne({ user: userId }).lean(),
    UserModel.findById(userId).select("role").lean().catch(() => null),
  ]);

  const values: Record<string, FeatureValueEntry> = {};
  const raw: Record<string, boolean | number | string> = {};

  // 1. Registry defaults
  for (const f of registry as any[]) {
    values[f.key] = { value: f.defaultValue, source: "default" };
    raw[f.key] = f.defaultValue;
  }

  // 2. Plan — prefer frozen snapshot
  const sub: any = subscription;
  const planFeatureValues = sub?.planSnapshot?.featureValues || sub?.plan?.featureValues;

  if (planFeatureValues) {
    for (const [k, v] of Object.entries(planFeatureValues)) {
      values[k] = { value: v as any, source: "plan" };
      raw[k] = v as any;
    }
  }

  // 3. Addons — accumulate
  //    ⭐ SAFETY NET: addons only grant features when there's an active
  //    subscription. addonSummary still populates so the UI can show them.
  const addonSummary: Record<string, { _id: string; name: string; purchaseCount: number }> = {};

  for (const purchase of addonPurchases as any[]) {
    const snapshot = purchase.addonSnapshot;
    const liveAddon = purchase.addon;
    const addonId = snapshot?.addonId || String(liveAddon?._id);
    const addonName = snapshot?.name || liveAddon?.name || "Addon";

    if (!addonSummary[addonId]) {
      addonSummary[addonId] = { _id: addonId, name: addonName, purchaseCount: 0 };
    }
    addonSummary[addonId].purchaseCount += 1;

    // ⭐ Skip feature contribution when there's no active subscription
    if (!sub) continue;

    const addonFV = snapshot?.featureValues || liveAddon?.featureValues;
    if (!addonFV) continue;

    for (const [k, v] of Object.entries(addonFV)) {
      const def = (registry as any[]).find((r) => r.key === k);
      if (!def) continue;

      if (def.type === "number") {
        raw[k] = Number(raw[k] || 0) + Number(v);
      } else if (def.type === "boolean") {
        raw[k] = !!(raw[k] || v);
      } else {
        raw[k] = v as any;
      }
      values[k] = { value: raw[k], source: "addon" };
    }
  }

  // 4. Teacher overrides
  const overrides: Record<string, any> = (teacherProfile as any)?.featureOverrides || {};
  const overrideExpiry: Record<string, Date | undefined> =
    (teacherProfile as any)?.featureOverrideExpiry || {};

  for (const [k, v] of Object.entries(overrides)) {
    if (v === undefined || v === null) continue;
    const expiry = overrideExpiry[k];
    if (expiry && new Date(expiry) < now) continue;
    values[k] = { value: v as any, source: "override" };
    raw[k] = v as any;
  }

  // 5. Admin = unlimited
  const isAdmin = (user as any)?.role === "admin";
  if (isAdmin) {
    for (const f of registry as any[]) {
      if (f.type === "number") raw[f.key] = 0;
      else if (f.type === "boolean") raw[f.key] = true;
      else if (f.type === "text") raw[f.key] = "";
      values[f.key] = { value: raw[f.key], source: "admin" };
    }
  }

  const livePlan = sub?.plan;
  return {
    plan: livePlan ? { _id: String(livePlan._id), name: livePlan.name, slug: livePlan.slug } : null,
    addons: Object.values(addonSummary),
    values,
    raw,
  };
}

export async function getFeatureValue(
  userId: string,
  key: string
): Promise<boolean | number | string | null> {
  const { raw } = await getEffectiveFeatures(userId);
  return raw[key] ?? null;
}
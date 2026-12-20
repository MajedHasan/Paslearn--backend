// src/modules/featureAccess/featureGate.ts
import { AppError } from "../../utils/appError";
import { getCachedFeatures } from "./featureCache";

export async function requireFeature(userId: string, key: string): Promise<void> {
  const { raw } = await getCachedFeatures(userId);
  const v = raw[key];
  if (v === null || v === undefined || v === false || v === 0) {
    throw new AppError(
      "This feature is not available on your current plan. Upgrade to unlock it.",
      403
    );
  }
}

/**
 * Check a static/count quota (e.g. max_courses). Pass currentUsage from a DB count.
 * Convention: limit === 0 means unlimited.
 */
export async function checkQuota(
  userId: string,
  key: string,
  currentUsage: number
): Promise<{ allowed: boolean; limit: number; used: number; remaining: number; unlimited: boolean }> {
  const { raw } = await getCachedFeatures(userId);
  const value = raw[key];
  if (typeof value !== "number") {
    return { allowed: false, limit: 0, used: currentUsage, remaining: 0, unlimited: false };
  }
  if (value === 0) {
    return { allowed: true, limit: 0, used: currentUsage, remaining: -1, unlimited: true };
  }
  return {
    allowed: currentUsage < value,
    limit: value,
    used: currentUsage,
    remaining: Math.max(0, value - currentUsage),
    unlimited: false,
  };
}

export async function requireQuota(
  userId: string,
  key: string,
  currentUsage: number,
  friendlyName?: string
): Promise<void> {
  const result = await checkQuota(userId, key, currentUsage);
  if (!result.allowed) {
    throw new AppError(
      `You've reached your plan's limit of ${result.limit} ${friendlyName || key}. Upgrade to add more.`,
      403
    );
  }
}

export async function getTextFeature(userId: string, key: string): Promise<string | null> {
  const { raw } = await getCachedFeatures(userId);
  const v = raw[key];
  return typeof v === "string" ? v : null;
}
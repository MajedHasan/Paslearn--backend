// src/modules/subscription/subscription.lifecycle.ts
import SubscriptionModel from "./subscription.model";
import { ISubscription, ExpireReason } from "./subscription.interface";
import { invalidateUserCache } from "../featureAccess/featureCache";
import {
  sendSubscriptionCancelledEmail,
  sendSubscriptionExpiredEmail,
} from "./subscriptionEmail.service";

// ═══════════════════════════════════════════════════════════════
// State transition matrix
// ═══════════════════════════════════════════════════════════════

const ALLOWED_TRANSITIONS: Record<string, string[]> = {
  pending:  ["trialing", "active", "expired"],
  trialing: ["active", "canceled", "expired"],
  active:   ["past_due", "canceled", "expired"],
  past_due: ["active", "canceled", "expired"],
  canceled: ["expired", "active"],
  expired:  ["pending", "trialing", "active"],
};

export function canTransition(from: string, to: string): boolean {
  return (ALLOWED_TRANSITIONS[from] || []).includes(to);
}

function assertTransition(sub: ISubscription, target: string) {
  if (!canTransition(sub.status, target)) {
    throw new Error(
      `Cannot transition subscription ${sub._id} from "${sub.status}" to "${target}"`
    );
  }
}

// ═══════════════════════════════════════════════════════════════
// Period math
// ═══════════════════════════════════════════════════════════════

function computeNextPeriodEnd(
  start: Date,
  cycle: "monthly" | "yearly" | "lifetime"
): Date | undefined {
  if (cycle === "lifetime") return undefined;
  const end = new Date(start);
  if (cycle === "monthly") end.setUTCMonth(end.getUTCMonth() + 1);
  if (cycle === "yearly") end.setUTCFullYear(end.getUTCFullYear() + 1);
  return end;
}

// ═══════════════════════════════════════════════════════════════
// Transitions
// ═══════════════════════════════════════════════════════════════

export const SubscriptionLifecycle = {
  async startTrial(sub: ISubscription, trialDays: number): Promise<ISubscription> {
    const now = new Date();
    const trialEnd = new Date(now.getTime() + trialDays * 24 * 60 * 60 * 1000);

    if (sub.status === "pending") sub.status = "trialing";
    else if (sub.status !== "trialing") {
      throw new Error(`Cannot start trial from status "${sub.status}"`);
    }

    sub.trialEndsAt = trialEnd;
    sub.currentPeriodStart = now;
    sub.currentPeriodEnd = trialEnd;
    sub.autoRenew = true;

    await sub.save();
    invalidateUserCache(String(sub.user));
    return sub;
  },

  async activate(sub: ISubscription): Promise<ISubscription> {
    assertTransition(sub, "active");
    const now = new Date();

    sub.status = "active";
    sub.currentPeriodStart = now;
    sub.currentPeriodEnd = computeNextPeriodEnd(now, sub.billingCycle);
    sub.dunningAttempts = 0;
    sub.nextDunningAt = undefined;
    sub.lastPaymentAttemptAt = now;
    sub.trialEndsAt = undefined;

    await sub.save();
    invalidateUserCache(String(sub.user));
    return sub;
  },

  async markPastDue(sub: ISubscription): Promise<ISubscription> {
    assertTransition(sub, "past_due");
    const now = new Date();

    sub.status = "past_due";
    sub.dunningAttempts += 1;
    sub.lastPaymentAttemptAt = now;
    sub.nextDunningAt = new Date(now.getTime() + 24 * 60 * 60 * 1000);

    await sub.save();
    invalidateUserCache(String(sub.user));
    return sub;
  },

  async retrySucceeded(sub: ISubscription): Promise<ISubscription> {
    if (sub.status !== "past_due") {
      throw new Error(`retrySucceeded requires past_due, got "${sub.status}"`);
    }
    const now = new Date();

    sub.status = "active";
    sub.currentPeriodStart = now;
    sub.currentPeriodEnd = computeNextPeriodEnd(now, sub.billingCycle);
    sub.dunningAttempts = 0;
    sub.nextDunningAt = undefined;
    sub.lastPaymentAttemptAt = now;

    await sub.save();
    invalidateUserCache(String(sub.user));
    return sub;
  },

  async cancelAtPeriodEnd(sub: ISubscription): Promise<ISubscription> {
    if (sub.status === "expired") {
      throw new Error("Subscription is already expired");
    }
    if (sub.billingCycle === "lifetime") {
      return this.cancelNow(sub, "canceled_by_user");
    }
    assertTransition(sub, "canceled");
    sub.status = "canceled";
    sub.cancelAtPeriodEnd = true;
    sub.canceledAt = new Date();
    sub.autoRenew = false;

    await sub.save();
    invalidateUserCache(String(sub.user));

    // ⭐ Fire-and-forget — user sees a "cancelled" confirmation email
    void sendSubscriptionCancelledEmail(sub);

    return sub;
  },

  async cancelNow(
    sub: ISubscription,
    reason: ExpireReason = "canceled_by_user"
  ): Promise<ISubscription> {
    const now = new Date();
    sub.status = "expired";
    sub.expiredAt = now;
    sub.expireReason = reason;
    sub.canceledAt = sub.canceledAt || now;
    sub.autoRenew = false;
    sub.cancelAtPeriodEnd = false;

    await sub.save();
    invalidateUserCache(String(sub.user));

    try {
      const { expireAddonsForUser } = await import("../addon/addonPurchase.service");
      await expireAddonsForUser(String(sub.user), reason);
    } catch (err: any) {
      console.error(
        "[lifecycle.cancelNow] addon expiry failed (sub already expired):",
        err?.message
      );
    }

    // ⭐ Fire-and-forget — treated as an "ended" event
    void sendSubscriptionExpiredEmail(sub);

    return sub;
  },

  async expire(sub: ISubscription, reason: ExpireReason): Promise<ISubscription> {
    if (sub.status === "expired") return sub;
    const now = new Date();
    sub.status = "expired";
    sub.expiredAt = now;
    sub.expireReason = reason;
    sub.autoRenew = false;
    sub.cancelAtPeriodEnd = false;

    await sub.save();
    invalidateUserCache(String(sub.user));

    try {
      const { expireAddonsForUser } = await import("../addon/addonPurchase.service");
      await expireAddonsForUser(String(sub.user), reason);
    } catch (err: any) {
      console.error(
        "[lifecycle.expire] addon expiry failed (sub already expired):",
        err?.message
      );
    }

    // ⭐ Fire-and-forget — user sees the "ended" email
    void sendSubscriptionExpiredEmail(sub);

    return sub;
  },

  async reactivate(
    sub: ISubscription,
    planFeatureValues: Record<string, any>
  ): Promise<ISubscription> {
    if (sub.status !== "expired") {
      throw new Error(`reactivate requires expired status, got "${sub.status}"`);
    }
    const now = new Date();
    sub.status = "active";
    sub.currentPeriodStart = now;
    sub.currentPeriodEnd = computeNextPeriodEnd(now, sub.billingCycle);
    sub.expiredAt = undefined;
    sub.expireReason = undefined;
    sub.canceledAt = undefined;
    sub.cancelAtPeriodEnd = false;
    sub.dunningAttempts = 0;
    sub.nextDunningAt = undefined;

    if (sub.planSnapshot) {
      sub.planSnapshot.featureValues = planFeatureValues;
      sub.planSnapshot.snapshotAt = now;
    }

    await sub.save();
    invalidateUserCache(String(sub.user));
    return sub;
  },

  async uncancel(sub: ISubscription): Promise<ISubscription> {
    if (sub.status !== "canceled") {
      throw new Error(`uncancel requires canceled status, got "${sub.status}"`);
    }
    assertTransition(sub, "active");
    sub.status = "active";
    sub.cancelAtPeriodEnd = false;
    sub.canceledAt = undefined;
    sub.autoRenew = true;

    await sub.save();
    invalidateUserCache(String(sub.user));
    return sub;
  },

  async advancePeriod(sub: ISubscription): Promise<ISubscription> {
    if (sub.status !== "active" && sub.status !== "past_due") {
      throw new Error(
        `advancePeriod requires active/past_due, got "${sub.status}"`
      );
    }
    const now = new Date();
    sub.currentPeriodStart = now;
    sub.currentPeriodEnd = computeNextPeriodEnd(now, sub.billingCycle);
    sub.status = "active";
    sub.dunningAttempts = 0;
    sub.nextDunningAt = undefined;

    await sub.save();
    invalidateUserCache(String(sub.user));
    return sub;
  },
};

// ═══════════════════════════════════════════════════════════════
// Cron helpers
// ═══════════════════════════════════════════════════════════════

export async function processExpiredTrials(): Promise<{
  expired: number;
  expiredIds: string[];
}> {
  const now = new Date();
  const candidates = await SubscriptionModel.find({
    status: "trialing",
    trialEndsAt: { $lte: now },
    stripeSubscriptionId: { $exists: false },
    paypalSubscriptionId: { $exists: false },
  });

  const expiredIds: string[] = [];
  for (const sub of candidates) {
    await SubscriptionLifecycle.expire(sub, "trial_ended");
    expiredIds.push(String(sub._id));
  }
  return { expired: expiredIds.length, expiredIds };
}

export async function processPendingCancellations(): Promise<{
  expired: number;
  expiredIds: string[];
}> {
  const now = new Date();
  const candidates = await SubscriptionModel.find({
    status: "canceled",
    currentPeriodEnd: { $lte: now },
  });

  const expiredIds: string[] = [];
  for (const sub of candidates) {
    await SubscriptionLifecycle.expire(sub, "canceled_by_user");
    expiredIds.push(String(sub._id));
  }
  return { expired: expiredIds.length, expiredIds };
}

export async function processPastDueExpiry(graceDays: number): Promise<{
  expired: number;
  expiredIds: string[];
  retryNeeded: string[];
}> {
  const now = new Date();
  const pastDue = await SubscriptionModel.find({ status: "past_due" });

  const expiredIds: string[] = [];
  const retryNeeded: string[] = [];
  const graceMs = graceDays * 24 * 60 * 60 * 1000;

  for (const sub of pastDue) {
    const periodEnd =
      sub.currentPeriodEnd?.getTime() || sub.currentPeriodStart.getTime();
    const standardDeadline = periodEnd + graceMs;

    const overrideDeadline = (sub as any).gracePeriodOverrideUntil
      ? (sub as any).gracePeriodOverrideUntil.getTime()
      : 0;
    const graceDeadline = Math.max(standardDeadline, overrideDeadline);

    if (now.getTime() > graceDeadline) {
      await SubscriptionLifecycle.expire(sub, "payment_failed");
      expiredIds.push(String(sub._id));
    } else if (sub.nextDunningAt && sub.nextDunningAt <= now) {
      retryNeeded.push(String(sub._id));
    }
  }

  return { expired: expiredIds.length, expiredIds, retryNeeded };
}
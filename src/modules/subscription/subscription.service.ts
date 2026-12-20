// src/modules/subscription/subscription.service.ts
import SubscriptionModel from "./subscription.model";
import PlanModel from "../plan/plan.model";
import { ISubscription } from "./subscription.interface";
import { buildPlanSnapshot } from "../plan/plan.service";
import { SubscriptionLifecycle } from "./subscription.lifecycle";
import { invalidateUserCache } from "../featureAccess/featureCache";
import { platformSettingsService } from "../platform-settings/settings.service";
import { AppError } from "../../utils/appError";
import {
  changeStripePlan,
  previewStripePlanChange,
  releaseStripeSchedule,
} from "./subscriptionCheckout.service";
import UserModel from "../../models/user.model";
import SubscriptionInvoiceModel from "./subscriptionInvoice.model";

/**
 * Legacy-compatible wrapper. Used by:
 *   - teacherProfile.service.createTeacherApplication
 *   - subscription.controller.createSubscriptionController
 *
 * If the plan is free → activates immediately.
 * If the plan has a free trial configured in platform settings → enters trialing.
 * Otherwise → pending (waiting for first payment).
 */
// ⭐ REPLACE the existing `createSubscription` function:

export async function createSubscription(
  userId: string,
  planId: string,
  billingCycle: "monthly" | "yearly" | "lifetime",
  startDate?: Date,
  endDate?: Date
): Promise<ISubscription> {
  const plan: any = await PlanModel.findById(planId);
  if (!plan) throw new AppError("Plan not found", 404);

  // Deactivate any existing non-terminal subscription for this user
  const existingActive = await SubscriptionModel.findOne({
    user: userId,
    status: { $in: ["pending", "trialing", "active", "past_due", "canceled"] },
  });
  if (existingActive) {
    await SubscriptionLifecycle.expire(existingActive, "admin_expired");
  }

  const now = startDate || new Date();

  // ⭐ Safe trial lookup — never crash if the method is missing
  let trialDays = 0;
  try {
    const fn = (platformSettingsService as any)?.getFreeTrialDays;
    if (typeof fn === "function") {
      trialDays = Number(await fn.call(platformSettingsService)) || 0;
    }
  } catch (err: any) {
    console.warn("[createSubscription] getFreeTrialDays failed, defaulting to 0:", err?.message);
    trialDays = 0;
  }

  const isFree = plan.price.amount === 0;

  let initialStatus: "pending" | "trialing" | "active" = "pending";
  if (isFree) initialStatus = "active";
  else if (trialDays > 0) initialStatus = "trialing";

  const snapshot = buildPlanSnapshot(plan);

  const sub = await SubscriptionModel.create({
    user: userId,
    plan: planId,
    status: initialStatus,
    billingCycle,
    startDate: now,
    endDate: endDate || undefined,
    autoRenew: true,
    planSnapshot: snapshot,
    currentPeriodStart: now,
    currentPeriodEnd: isFree
      ? undefined
      : trialDays > 0
      ? new Date(now.getTime() + trialDays * 24 * 60 * 60 * 1000)
      : undefined,
    trialEndsAt: !isFree && trialDays > 0
      ? new Date(now.getTime() + trialDays * 24 * 60 * 60 * 1000)
      : undefined,
  });

  invalidateUserCache(userId);
  return sub;
}

// ═══════════════════════════════════════════════════════════════
// Existing getters (preserved)
// ═══════════════════════════════════════════════════════════════

export async function getAllSubscriptions(filter: Record<string, any> = {}): Promise<ISubscription[]> {
  return SubscriptionModel.find(filter)
    .populate("user", "name email role")
    .populate("plan", "name slug")
    .sort({ createdAt: -1 })
    .lean() as unknown as ISubscription[];
}

export async function getUserSubscriptions(userId: string): Promise<ISubscription[]> {
  return SubscriptionModel.find({ user: userId })
    .populate("plan")
    .sort({ createdAt: -1 })
    .lean() as unknown as ISubscription[];
}

export async function getSubscriptionById(id: string): Promise<ISubscription | null> {
  return SubscriptionModel.findById(id)
    .populate("user", "name email role")
    .populate("plan")
    .lean();
}

// In subscription.service.ts — replace the existing getActiveSubscription function
export async function getActiveSubscription(userId: string): Promise<any> {
  const sub: any = await SubscriptionModel.findOne({
    user: userId,
    $or: [
      { status: { $in: ["pending", "trialing", "active", "past_due"] } },
      { status: "canceled", currentPeriodEnd: { $gt: new Date() } },
    ],
  })
    .populate("plan")
    .lean();

  if (!sub) return null;

  // ⭐ Surface pending downgrade as a first-class field for the frontend
  const pendingPlanId = sub.metadata?.pendingPlanId;
  if (pendingPlanId) {
    const pendingPlan: any = await PlanModel.findById(pendingPlanId).lean();
    if (pendingPlan) {
      sub.pendingPlanChange = {
        planId: String(pendingPlanId),
        planName: pendingPlan.name,
        planSlug: pendingPlan.slug,
        price: pendingPlan.price,
        effectiveAt: sub.metadata?.pendingPlanEffectiveAt || sub.currentPeriodEnd,
      };
    } else {
      sub.pendingPlanChange = null;
    }
  } else {
    sub.pendingPlanChange = null;
  }

  return sub;
}

// ═══════════════════════════════════════════════════════════════
// Legacy cancel — now goes through lifecycle (schedule cancel-at-end)
// ═══════════════════════════════════════════════════════════════

export async function cancelSubscription(id: string): Promise<ISubscription | null> {
  const sub = await SubscriptionModel.findById(id);
  if (!sub) throw new AppError("Subscription not found", 404);
  await SubscriptionLifecycle.cancelAtPeriodEnd(sub);
  return sub.toObject();
}

// ═══════════════════════════════════════════════════════════════
// Legacy update — protected fields blocked
// ═══════════════════════════════════════════════════════════════

export async function updateSubscription(
  id: string,
  payload: Partial<ISubscription>
): Promise<ISubscription | null> {
  const sub = await SubscriptionModel.findById(id);
  if (!sub) return null;

  // Block lifecycle-critical fields — must go through lifecycle methods
  const blocked = ["status", "planSnapshot", "trialEndsAt", "expiredAt", "expireReason"];
  for (const k of blocked) delete (payload as any)[k];

  Object.assign(sub, payload);
  await sub.save();
  invalidateUserCache(String(sub.user));
  return sub.toObject();
}

// ═══════════════════════════════════════════════════════════════
// New lifecycle methods
// ═══════════════════════════════════════════════════════════════

/**
 * User or admin requests cancellation → scheduled for period end.
 */
export async function requestCancellation(
  subId: string,
  userId: string,
  byAdmin = false
): Promise<ISubscription> {
  const sub = await SubscriptionModel.findOne(
    byAdmin ? { _id: subId } : { _id: subId, user: userId }
  );
  if (!sub) throw new AppError("Subscription not found", 404);
  if (sub.status === "expired") throw new AppError("Subscription already expired", 400);

  await SubscriptionLifecycle.cancelAtPeriodEnd(sub);
  return sub.toObject();
}

/**
 * User un-cancels before period end.
 */
export async function uncancelSubscription(
  subId: string,
  userId: string
): Promise<ISubscription> {
  const sub = await SubscriptionModel.findOne({ _id: subId, user: userId });
  if (!sub) throw new AppError("Subscription not found", 404);
  if (sub.status !== "canceled") {
    throw new AppError("Only scheduled cancellations can be undone", 400);
  }
  await SubscriptionLifecycle.uncancel(sub);
  return sub.toObject();
}

/**
 * Immediate cancel (used by admin).
 */
export async function forceExpire(
  subId: string,
  reason: any = "admin_expired"
): Promise<ISubscription> {
  const sub = await SubscriptionModel.findById(subId);
  if (!sub) throw new AppError("Subscription not found", 404);
  await SubscriptionLifecycle.expire(sub, reason);
  return sub.toObject();
}

/**
 * Upgrade / downgrade to a different plan.
 * For Phase 2 this is a clean cancel-and-create.
 * Proration lands in Phase 4 when real Stripe billing is wired.
 */
export async function changePlan(
  subId: string,
  userId: string,
  newPlanId: string
): Promise<{ subscription: ISubscription; scheduled: boolean; effectiveAt?: string }> {
  const sub = await SubscriptionModel.findOne({ _id: subId, user: userId });
  if (!sub) throw new AppError("Subscription not found", 404);
  if (!["active", "trialing", "past_due"].includes(sub.status)) {
    throw new AppError("Only active subscriptions can change plans", 400);
  }
  if (String(sub.plan) === newPlanId) {
    throw new AppError("Already on this plan", 400);
  }

  const newPlan: any = await PlanModel.findById(newPlanId);
  if (!newPlan || !newPlan.isActive) throw new AppError("Plan not available", 404);

  // Stripe-backed → scheduled-or-immediate based on direction
  if ((sub as any).stripeSubscriptionId) {
    const result = await changeStripePlan({
      stripeSubscriptionId: (sub as any).stripeSubscriptionId,
      newPlanId,
      prorate: true,
    });

    const refreshed = await SubscriptionModel.findById(subId);
    if (!refreshed) throw new AppError("Subscription not found after change", 500);

    return {
      subscription: refreshed.toObject() as any,
      scheduled: result.scheduled,
      effectiveAt: result.effectiveAt?.toISOString(),
    };
  }

  // Fallback: manual sub — cancel + recreate
  await SubscriptionLifecycle.expire(sub, "admin_expired");
  const fresh = await createSubscription(userId, newPlanId, newPlan.price.billingCycle);
  return { subscription: fresh, scheduled: false, effectiveAt: new Date().toISOString() };
}

export async function previewPlanChange(
  subId: string,
  userId: string,
  newPlanId: string
): Promise<{
  currentPlanId: string;
  newPlanId: string;
  prorationAmount: number;
  chargeToday: number;
  currency: string;
  nextInvoiceDate: Date;
  effectiveAt: Date;
  isUpgrade: boolean;
  isDowngrade: boolean;
  isLateral: boolean;
}> {
  const sub = await SubscriptionModel.findOne({ _id: subId, user: userId });
  if (!sub) throw new AppError("Subscription not found", 404);
  if (!(sub as any).stripeSubscriptionId) {
    throw new AppError("Proration preview requires a Stripe-backed subscription", 400);
  }
  return previewStripePlanChange({
    stripeSubscriptionId: (sub as any).stripeSubscriptionId,
    newPlanId,
  });
}
/**
 * Reactivate an expired subscription.
 */
export async function reactivateSubscription(
  subId: string,
  userId: string
): Promise<ISubscription> {
  const sub = await SubscriptionModel.findOne({ _id: subId, user: userId });
  if (!sub) throw new AppError("Subscription not found", 404);
  if (sub.status !== "expired") {
    throw new AppError("Only expired subscriptions can be reactivated", 400);
  }

  const plan: any = await PlanModel.findById(sub.plan);
  if (!plan || !plan.isActive) throw new AppError("Plan no longer available", 404);

  await SubscriptionLifecycle.reactivate(sub, plan.featureValues || {});
  return sub.toObject();
}

// ═══════════════════════════════════════════════════════════════
// ⭐ Admin — paginated + searchable list
// ═══════════════════════════════════════════════════════════════

export async function adminListSubscriptions(params: {
  status?: string;
  search?: string;
  planId?: string;
  page?: number;
  limit?: number;
}): Promise<{
  data: any[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
}> {
  const page = Math.max(1, params.page || 1);
  const limit = Math.min(100, params.limit || 20);
  const skip = (page - 1) * limit;

  const filter: any = {};
  if (params.status && params.status !== "all") {
    filter.status = params.status;
  }
  if (params.planId) filter.plan = params.planId;

  if (params.search && params.search.trim()) {
    const users = await UserModel.find({
      $or: [
        { email: { $regex: params.search.trim(), $options: "i" } },
        { name: { $regex: params.search.trim(), $options: "i" } },
      ],
    })
      .select("_id")
      .limit(200)
      .lean();
    const userIds = users.map((u: any) => u._id);
    filter.user = { $in: userIds };
  }

  const [data, total] = await Promise.all([
    SubscriptionModel.find(filter)
      .populate("user", "name email role profileImageUrl")
      .populate("plan", "name slug price featureValues")
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean(),
    SubscriptionModel.countDocuments(filter),
  ]);

  return {
    data,
    total,
    page,
    limit,
    totalPages: Math.ceil(total / limit),
  };
}

// ═══════════════════════════════════════════════════════════════
// ⭐ Admin — full detail with invoices
// ═══════════════════════════════════════════════════════════════

export async function adminGetSubscriptionDetail(subscriptionId: string): Promise<{
  subscription: any;
  invoices: any[];
}> {
  const subscription = await SubscriptionModel.findById(subscriptionId)
    .populate("user", "name email role profileImageUrl stripeCustomerId")
    .populate("plan", "name slug price featureValues")
    .lean();

  if (!subscription) throw new AppError("Subscription not found", 404);

  const invoices = await SubscriptionInvoiceModel.find({
    subscription: subscriptionId,
  })
    .sort({ createdAt: -1 })
    .lean();

  return { subscription, invoices };
}


/**
 * Cancel a scheduled downgrade. Releases the Stripe schedule and clears
 * the pendingPlanChange metadata. Current plan continues unchanged.
 */
export async function cancelScheduledDowngrade(
  subId: string,
  userId: string
): Promise<ISubscription> {
  const sub: any = await SubscriptionModel.findOne({ _id: subId, user: userId });
  if (!sub) throw new AppError("Subscription not found", 404);

  if (!sub.metadata?.pendingPlanId) {
    throw new AppError("No scheduled plan change to cancel", 400);
  }

  if (sub.stripeSubscriptionId) {
    await releaseStripeSchedule(sub.stripeSubscriptionId);
  }

  if (sub.metadata) {
    delete sub.metadata.pendingPlanId;
    delete sub.metadata.pendingPlanEffectiveAt;
    sub.markModified("metadata");
  }
  await sub.save();
  invalidateUserCache(String(sub.user));
  return sub.toObject();
}
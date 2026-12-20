// src/modules/subscription/subscriptionCheckout.service.ts
import Stripe from "stripe";
import SubscriptionModel from "./subscription.model";
import PlanModel from "../plan/plan.model";
import UserModel from "../../models/user.model";
import { buildPlanSnapshot } from "../plan/plan.service";
import { SubscriptionLifecycle } from "./subscription.lifecycle";
import { invalidateUserCache } from "../featureAccess/featureCache";
import { AppError } from "../../utils/appError";

let stripe: Stripe | null = null;
function getStripe(): Stripe {
  if (!stripe) {
    const key = process.env.STRIPE_SECRET_KEY;
    if (!key) throw new AppError("STRIPE_SECRET_KEY not configured", 500);
    stripe = new Stripe(key);
  }
  return stripe;
}

// ═══════════════════════════════════════════════════════════════
// Price + customer helpers
// ═══════════════════════════════════════════════════════════════

export async function ensureStripePrice(plan: any): Promise<{ priceId: string; productId: string }> {
  const s = getStripe();
  if (plan.stripePriceId && plan.stripeProductId) {
    return { priceId: plan.stripePriceId, productId: plan.stripeProductId };
  }
  if (plan.price.billingCycle === "lifetime") {
    throw new AppError("Lifetime plans cannot be subscribed via Stripe recurring billing.", 400);
  }
  const product = await s.products.create({
    name: plan.name,
    description: plan.description || undefined,
    metadata: { planId: String(plan._id), planSlug: plan.slug },
  });
  const interval: "day" | "week" | "month" | "year" =
    plan.price.billingCycle === "monthly" ? "month" :
    plan.price.billingCycle === "yearly" ? "year" : "month";
  const price = await s.prices.create({
    product: product.id,
    unit_amount: Math.round(plan.price.amount * 100),
    currency: plan.price.currency.toLowerCase(),
    recurring: { interval },
    metadata: { planId: String(plan._id) },
  });
  plan.stripeProductId = product.id;
  plan.stripePriceId = price.id;
  plan.externalPriceSyncedAt = new Date();
  await plan.save();
  return { priceId: price.id, productId: product.id };
}

async function ensureStripeCustomer(userId: string): Promise<string> {
  const user: any = await UserModel.findById(userId).lean();
  if (!user) throw new AppError("User not found", 404);
  if (user.stripeCustomerId) return user.stripeCustomerId;
  const s = getStripe();
  const customer = await s.customers.create({
    email: user.email, name: user.name, metadata: { userId: String(user._id) },
  });
  await UserModel.updateOne({ _id: userId }, { $set: { stripeCustomerId: customer.id } });
  return customer.id;
}

async function extractClientSecret(s: Stripe, stripeSub: any): Promise<string | undefined> {
  const latestInvoice = stripeSub.latest_invoice;
  if (latestInvoice && typeof latestInvoice === "object") {
    const cs = (latestInvoice as any).confirmation_secret?.client_secret;
    if (cs) return cs;
    const pi = (latestInvoice as any).payment_intent;
    if (pi && typeof pi === "object" && pi.client_secret) return pi.client_secret;
    if (typeof pi === "string") {
      try { const obj = await s.paymentIntents.retrieve(pi); if (obj.client_secret) return obj.client_secret; } catch {}
    }
  }
  const invoiceId = typeof latestInvoice === "string" ? latestInvoice : (latestInvoice as any)?.id;
  if (!invoiceId) return undefined;

  try {
    const inv: any = await s.invoices.retrieve(invoiceId);
    const cs = inv?.confirmation_secret?.client_secret; if (cs) return cs;
    const pi = inv?.payment_intent;
    if (pi && typeof pi === "object" && pi.client_secret) return pi.client_secret;
    if (typeof pi === "string") {
      try { const obj = await s.paymentIntents.retrieve(pi); if (obj.client_secret) return obj.client_secret; } catch {}
    }
  } catch {}

  try {
    const inv: any = await s.invoices.retrieve(invoiceId, { expand: ["confirmation_secret"] });
    const cs = inv?.confirmation_secret?.client_secret; if (cs) return cs;
  } catch {}

  try {
    const inv: any = await s.invoices.retrieve(invoiceId, { expand: ["payment_intent"] });
    const pi = inv?.payment_intent;
    if (pi && typeof pi === "object" && pi.client_secret) return pi.client_secret;
    if (typeof pi === "string") {
      try { const obj = await s.paymentIntents.retrieve(pi); if (obj.client_secret) return obj.client_secret; } catch {}
    }
  } catch {}

  console.error("[stripe] extractClientSecret: all paths exhausted", {
    invoiceId,
    invoiceStatus: latestInvoice && typeof latestInvoice === "object" ? (latestInvoice as any).status : "(not expanded)",
    hasConfirmationSecret: latestInvoice && typeof latestInvoice === "object" ? !!(latestInvoice as any).confirmation_secret : false,
    hasPaymentIntent: latestInvoice && typeof latestInvoice === "object" ? !!(latestInvoice as any).payment_intent : false,
    subscriptionStatus: stripeSub.status,
    subscriptionId: stripeSub.id,
  });
  return undefined;
}

function getSubscriptionPeriodEnd(stripeSub: any): Date | null {
  const itemEnd =
    stripeSub?.items?.data?.[0]?.current_period_end ??
    (stripeSub?.items?.data?.[0] as any)?.current_period_end;
  const topEnd = (stripeSub as any)?.current_period_end;
  const ts = Number(itemEnd ?? topEnd ?? 0);
  if (!ts) return null;
  return new Date(ts * 1000);
}

function buildCheckoutResponse(clientSecret: string, stripeSubId: string, localSubId: string) {
  return {
    clientSecret,
    subscriptionId: stripeSubId,
    localSubscriptionId: localSubId,
    publishableKey:
      process.env.STRIPE_PUBLISHABLE_KEY ||
      process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY ||
      "",
  };
}

async function tryReusePendingSubscription(pendingSub: any) {
  if (!pendingSub.stripeSubscriptionId) return null;
  const s = getStripe();
  try {
    const stripeSub: any = await s.subscriptions.retrieve(pendingSub.stripeSubscriptionId, { expand: ["latest_invoice"] });
    if (stripeSub.status === "canceled" || stripeSub.status === "incomplete_expired") return null;
    if (stripeSub.status === "active" || stripeSub.status === "trialing") return null;
    const clientSecret = await extractClientSecret(s, stripeSub);
    if (!clientSecret) return null;
    return buildCheckoutResponse(clientSecret, String(stripeSub.id), String(pendingSub._id));
  } catch (err: any) {
    console.warn("[tryReusePendingSubscription] failed:", err?.message);
    return null;
  }
}

async function cleanupPendingSubscription(pendingSub: any): Promise<void> {
  if (pendingSub.stripeSubscriptionId) {
    try { await getStripe().subscriptions.cancel(pendingSub.stripeSubscriptionId); } catch {}
  }
  try { await SubscriptionModel.deleteOne({ _id: pendingSub._id }); } catch {}
}

// ═══════════════════════════════════════════════════════════════
// Schedule / release / reconcile (downgrade flow)
// ═══════════════════════════════════════════════════════════════

export async function scheduleDowngradeAtPeriodEnd(params: {
  stripeSubscriptionId: string;
  newPlanId: string;
  newPriceId: string;
}): Promise<{ effectiveAt: Date; scheduleId: string }> {
  const s = getStripe();
  const stripeSub: any = await s.subscriptions.retrieve(params.stripeSubscriptionId);

  if (stripeSub.schedule) {
    try { await s.subscriptionSchedules.release(stripeSub.schedule as string); }
    catch (err: any) { console.warn("[scheduleDowngrade] release existing failed:", err?.message); }
  }

  const periodEnd = getSubscriptionPeriodEnd(stripeSub);
  if (!periodEnd) {
    throw new AppError(
      "Stripe subscription is missing current_period_end — cannot schedule downgrade.",
      500
    );
  }
  const periodEndUnix = Math.floor(periodEnd.getTime() / 1000);

  const schedule = await s.subscriptionSchedules.create({
    from_subscription: params.stripeSubscriptionId,
  });

  const currentPhase: any = schedule.phases[0];
  const currentPriceId =
    typeof currentPhase.items[0].price === "string"
      ? currentPhase.items[0].price
      : (currentPhase.items[0].price as any).id;

  await s.subscriptionSchedules.update(schedule.id, {
    end_behavior: "release",
    phases: [
      {
        items: [{ price: currentPriceId }],
        start_date: currentPhase.start_date,
        end_date: periodEndUnix,
        proration_behavior: "none",
      },
      {
        items: [{ price: params.newPriceId }],
        proration_behavior: "none",
        billing_cycle_anchor: "phase_start",
      },
    ],
  });

  return { effectiveAt: periodEnd, scheduleId: schedule.id };
}

export async function releaseStripeSchedule(stripeSubscriptionId: string): Promise<void> {
  const s = getStripe();
  try {
    const stripeSub: any = await s.subscriptions.retrieve(stripeSubscriptionId);
    if (stripeSub.schedule) {
      await s.subscriptionSchedules.release(stripeSub.schedule as string);
    }
  } catch (err: any) {
    console.warn("[releaseStripeSchedule] failed:", err?.message);
  }
}

export async function reconcileLocalPlanFromStripe(
  localSub: any,
  stripeSub: any
): Promise<boolean> {
  const item: any = stripeSub.items?.data?.[0];
  if (!item) return false;
  const stripePriceId =
    typeof item.price === "string" ? item.price : (item.price as any)?.id;
  if (!stripePriceId) return false;

  const matchingPlan: any = await PlanModel.findOne({ stripePriceId }).lean();
  if (!matchingPlan) return false;
  if (String(localSub.plan) === String(matchingPlan._id)) {
    return false;
  }

  localSub.plan = matchingPlan._id;
  localSub.billingCycle = matchingPlan.price.billingCycle;
  localSub.planSnapshot = buildPlanSnapshot(matchingPlan);
  if (localSub.metadata) {
    delete localSub.metadata.pendingPlanId;
    delete localSub.metadata.pendingPlanEffectiveAt;
  }
  await localSub.save();
  invalidateUserCache(String(localSub.user));
  console.log(
    `[stripe] reconciled local sub ${localSub._id} → ${matchingPlan.name}`
  );
  return true;
}

// ═══════════════════════════════════════════════════════════════
// ⭐ Create subscription — now accepts + stores affiliateCode
// ═══════════════════════════════════════════════════════════════

export async function createStripeCheckout(params: {
  userId: string;
  planId: string;
  affiliateCode?: string;      // ⭐ NEW
}): Promise<ReturnType<typeof buildCheckoutResponse>> {
  const s = getStripe();
  const plan: any = await PlanModel.findById(params.planId);
  if (!plan) throw new AppError("Plan not found", 404);
  if (!plan.isActive) throw new AppError("Plan is not available", 400);
  if (plan.price.amount <= 0) throw new AppError("Free plans do not require checkout", 400);
  if (plan.price.billingCycle === "lifetime") {
    throw new AppError("Lifetime plans cannot be subscribed via Stripe. Use one-time checkout.", 400);
  }

  // STEP 1 — Reuse existing pending for SAME plan
  const existingPendingSamePlan = await SubscriptionModel.findOne({
    user: params.userId, status: "pending", plan: params.planId,
    stripeSubscriptionId: { $exists: true, $ne: null },
  });
  if (existingPendingSamePlan) {
    const reused = await tryReusePendingSubscription(existingPendingSamePlan);
    if (reused) { invalidateUserCache(params.userId); return reused; }
    await cleanupPendingSubscription(existingPendingSamePlan);
  }

  // STEP 2 — Clean up pending on DIFFERENT plan
  const pendingOtherPlan = await SubscriptionModel.findOne({
    user: params.userId, status: "pending", plan: { $ne: params.planId },
  });
  if (pendingOtherPlan) await cleanupPendingSubscription(pendingOtherPlan);

  // STEP 3 — Block active/trialing subs
  const blockingSub = await SubscriptionModel.findOne({
    user: params.userId,
    $or: [
      { status: { $in: ["active", "past_due"] } },
      { status: "trialing", stripeSubscriptionId: { $ne: null } },
      { status: "trialing", paypalSubscriptionId: { $ne: null } },
      { status: "canceled", currentPeriodEnd: { $gt: new Date() } },
    ],
  });
  if (blockingSub) {
    throw new AppError(
      blockingSub.status === "canceled"
        ? "Your subscription is scheduled to cancel at period end. Reactivate it first."
        : "You already have an active subscription. Change your plan from subscription settings.",
      400
    );
  }

  // STEP 3b — Expire unpaid trial
  const unpaidTrial = await SubscriptionModel.findOne({
    user: params.userId, status: "trialing",
    stripeSubscriptionId: null, paypalSubscriptionId: null,
  });
  if (unpaidTrial) await SubscriptionLifecycle.expire(unpaidTrial, "canceled_by_user");

  // STEP 4 — Customer + price
  const customerId = await ensureStripeCustomer(params.userId);
  const { priceId } = await ensureStripePrice(plan);

  // STEP 5 — Local pending sub
  const snapshot = buildPlanSnapshot(plan);

  // ⭐ Validate affiliate code if provided (existence + non-self-referral)
  let affiliateCode: string | undefined;
  let affiliateUserId: any = undefined;
  if (params.affiliateCode) {
    try {
      const { affiliateService } = await import("../affiliate/affiliate.service");
      const profile = await affiliateService.findByCode(
        params.affiliateCode.trim().toUpperCase()
      );
      if (profile && String(profile.user) !== String(params.userId)) {
        affiliateCode = profile.referralCode;
        affiliateUserId = profile.user;
      }
    } catch (err: any) {
      console.warn("[checkout] affiliate lookup failed:", err?.message);
    }
  }

  const localSub = await SubscriptionModel.create({
    user: params.userId,
    plan: plan._id,
    status: "pending",
    billingCycle: plan.price.billingCycle,
    startDate: new Date(),
    autoRenew: true,
    planSnapshot: snapshot,
    currentPeriodStart: new Date(),
    affiliateCode,            // ⭐ NEW
    affiliateUserId,          // ⭐ NEW
  });

  // STEP 6 — Stripe sub
  let stripeSub: any;
  try {
    stripeSub = await s.subscriptions.create({
      customer: customerId,
      items: [{ price: priceId }],
      payment_behavior: "default_incomplete",
      payment_settings: { save_default_payment_method: "on_subscription", payment_method_types: ["card"] },
      expand: ["latest_invoice"],
      metadata: {
        userId: params.userId,
        planId: params.planId,
        localSubscriptionId: String(localSub._id),
        affiliateCode: affiliateCode || "",
      },
    });
  } catch (err: any) {
    await SubscriptionModel.deleteOne({ _id: localSub._id });
    throw new AppError(err?.message || "Failed to create Stripe subscription", 500);
  }

  (localSub as any).stripeSubscriptionId = stripeSub.id;
  await localSub.save();

  // STEP 7 — Client secret
  const clientSecret = await extractClientSecret(s, stripeSub);
  if (!clientSecret) {
    try { await s.subscriptions.cancel(stripeSub.id); } catch {}
    await SubscriptionModel.deleteOne({ _id: localSub._id });
    throw new AppError("Stripe did not return a payment client secret. Check backend logs.", 500);
  }

  invalidateUserCache(params.userId);
  return buildCheckoutResponse(clientSecret, stripeSub.id, String(localSub._id));
}

// ═══════════════════════════════════════════════════════════════
// Plan change preview / apply
// ═══════════════════════════════════════════════════════════════

export interface PlanChangePreview {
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
}

export async function previewStripePlanChange(params: {
  stripeSubscriptionId: string;
  newPlanId: string;
}): Promise<PlanChangePreview> {
  const s = getStripe();
  const stripeSub: any = await s.subscriptions.retrieve(params.stripeSubscriptionId);
  const currentPlanId = stripeSub.metadata?.planId;
  if (!currentPlanId) throw new AppError("Subscription missing plan metadata", 500);

  const newPlan: any = await PlanModel.findById(params.newPlanId);
  if (!newPlan) throw new AppError("New plan not found", 404);
  if (!newPlan.isActive) throw new AppError("New plan is not available", 400);
  if (newPlan.price.billingCycle === "lifetime") {
    throw new AppError("Cannot upgrade to a lifetime plan via Stripe subscription", 400);
  }

  const currentPlan: any = await PlanModel.findById(currentPlanId).lean();
  const currentAmount = Number(currentPlan?.price?.amount || 0);
  const newAmount = Number(newPlan.price.amount || 0);
  const isUpgrade = newAmount > currentAmount;
  const isDowngrade = newAmount < currentAmount;
  const isLateral = newAmount === currentAmount;

  const currentPeriodEnd = getSubscriptionPeriodEnd(stripeSub) || new Date();

  if (isDowngrade) {
    return {
      currentPlanId,
      newPlanId: params.newPlanId,
      prorationAmount: 0,
      chargeToday: 0,
      currency: String(
        currentPlan?.price?.currency || newPlan.price.currency || "USD"
      ).toUpperCase(),
      nextInvoiceDate: currentPeriodEnd,
      effectiveAt: currentPeriodEnd,
      isUpgrade: false,
      isDowngrade: true,
      isLateral: false,
    };
  }

  const { priceId } = await ensureStripePrice(newPlan);
  const customerId =
    typeof stripeSub.customer === "string"
      ? stripeSub.customer
      : (stripeSub.customer as any)?.id;
  const currentItemId = stripeSub.items.data[0].id;

  const invoicesResource = s.invoices as any;
  let previewInvoice: any;
  if (typeof invoicesResource.createPreview === "function") {
    previewInvoice = await invoicesResource.createPreview({
      customer: customerId,
      subscription: params.stripeSubscriptionId,
      subscription_details: {
        items: [{ id: currentItemId, price: priceId }],
        proration_behavior: "create_prorations",
      },
    });
  } else if (typeof invoicesResource.retrieveUpcoming === "function") {
    previewInvoice = await invoicesResource.retrieveUpcoming({
      customer: customerId,
      subscription: params.stripeSubscriptionId,
      subscription_items: [{ id: currentItemId, price: priceId }],
      subscription_proration_behavior: "create_prorations",
    });
  } else {
    throw new AppError("Stripe SDK is too old — please upgrade: npm install stripe@latest", 500);
  }

  const prorationAmount = (previewInvoice.amount_due || 0) / 100;

  return {
    currentPlanId,
    newPlanId: params.newPlanId,
    prorationAmount,
    chargeToday: isLateral ? 0 : Math.max(0, prorationAmount),
    currency: String(previewInvoice.currency || "usd").toUpperCase(),
    nextInvoiceDate: currentPeriodEnd,
    effectiveAt: new Date(),
    isUpgrade,
    isDowngrade: false,
    isLateral,
  };
}

export async function changeStripePlan(params: {
  stripeSubscriptionId: string;
  newPlanId: string;
  prorate?: boolean;
}): Promise<{ scheduled: boolean; effectiveAt?: Date }> {
  const s = getStripe();
  const stripeSub: any = await s.subscriptions.retrieve(params.stripeSubscriptionId);
  if (!stripeSub.items.data[0]) throw new AppError("Subscription has no items", 500);

  const newPlan: any = await PlanModel.findById(params.newPlanId);
  if (!newPlan) throw new AppError("New plan not found", 404);
  if (!newPlan.isActive) throw new AppError("New plan is not available", 400);
  if (newPlan.price.billingCycle === "lifetime") {
    throw new AppError("Cannot move to a lifetime plan via subscription change", 400);
  }

  const currentPlanId = stripeSub.metadata?.planId;
  const currentPlan: any = currentPlanId ? await PlanModel.findById(currentPlanId).lean() : null;
  const currentAmount = Number(currentPlan?.price?.amount || 0);
  const newAmount = Number(newPlan.price.amount || 0);

  const { priceId } = await ensureStripePrice(newPlan);

  if (newAmount < currentAmount) {
    const { effectiveAt } = await scheduleDowngradeAtPeriodEnd({
      stripeSubscriptionId: params.stripeSubscriptionId,
      newPlanId: params.newPlanId,
      newPriceId: priceId,
    });

    const localSub: any = await SubscriptionModel.findOne({
      stripeSubscriptionId: params.stripeSubscriptionId,
    });
    if (localSub) {
      localSub.metadata = {
        ...(localSub.metadata || {}),
        pendingPlanId: params.newPlanId,
        pendingPlanEffectiveAt: effectiveAt.toISOString(),
      };
      await localSub.save();
      invalidateUserCache(String(localSub.user));
    }
    return { scheduled: true, effectiveAt };
  }

  if (stripeSub.schedule) {
    try { await s.subscriptionSchedules.release(stripeSub.schedule as string); } catch {}
  }

  await s.subscriptions.update(params.stripeSubscriptionId, {
    items: [{ id: stripeSub.items.data[0].id, price: priceId }],
    proration_behavior: params.prorate !== false ? "create_prorations" : "none",
    metadata: {
      userId: stripeSub.metadata?.userId || "",
      planId: params.newPlanId,
      localSubscriptionId: stripeSub.metadata?.localSubscriptionId || "",
      affiliateCode: stripeSub.metadata?.affiliateCode || "",
    },
  });

  const snapshot = buildPlanSnapshot(newPlan);
  const localSub: any = await SubscriptionModel.findOne({
    stripeSubscriptionId: params.stripeSubscriptionId,
  });
  if (localSub) {
    localSub.plan = newPlan._id;
    localSub.billingCycle = newPlan.price.billingCycle;
    localSub.planSnapshot = snapshot;
    if (localSub.metadata) {
      delete localSub.metadata.pendingPlanId;
      delete localSub.metadata.pendingPlanEffectiveAt;
    }
    await localSub.save();
    invalidateUserCache(String(localSub.user));
  }

  return { scheduled: false, effectiveAt: new Date() };
}

// ═══════════════════════════════════════════════════════════════
// Cancel / un-cancel
// ═══════════════════════════════════════════════════════════════

export async function cancelStripeAtPeriodEnd(stripeSubscriptionId: string): Promise<void> {
  await getStripe().subscriptions.update(stripeSubscriptionId, { cancel_at_period_end: true });
}

export async function uncancelStripe(stripeSubscriptionId: string): Promise<void> {
  await getStripe().subscriptions.update(stripeSubscriptionId, { cancel_at_period_end: false });
}

export async function cancelStripeNow(stripeSubscriptionId: string): Promise<void> {
  const s = getStripe();
  try { await s.subscriptions.cancel(stripeSubscriptionId); }
  catch (err: any) { if (err?.code !== "resource_missing") throw err; }
}

// ═══════════════════════════════════════════════════════════════
// Payment methods + portal
// ═══════════════════════════════════════════════════════════════

export interface SavedPaymentMethod {
  id: string; brand: string; last4: string; expMonth: number; expYear: number;
  country?: string; isDefault: boolean;
}

export async function listStripePaymentMethods(userId: string): Promise<SavedPaymentMethod[]> {
  const user: any = await UserModel.findById(userId).select("stripeCustomerId").lean();
  if (!user?.stripeCustomerId) return [];
  const s = getStripe();
  try {
    const methods = await s.paymentMethods.list({ customer: user.stripeCustomerId, type: "card" });
    let defaultPmId: string | null = null;
    try {
      const customer: any = await s.customers.retrieve(user.stripeCustomerId);
      if (customer && !customer.deleted) {
        const def = customer.invoice_settings?.default_payment_method;
        defaultPmId = typeof def === "string" ? def : def?.id || null;
      }
    } catch {}
    return methods.data.map((pm: any) => ({
      id: pm.id,
      brand: String(pm.card?.brand || "card"),
      last4: String(pm.card?.last4 || "****"),
      expMonth: Number(pm.card?.exp_month || 0),
      expYear: Number(pm.card?.exp_year || 0),
      country: pm.card?.country,
      isDefault: defaultPmId !== null && pm.id === defaultPmId,
    }));
  } catch (err: any) {
    console.error("[listStripePaymentMethods] failed:", err?.message);
    return [];
  }
}

export async function createStripePortalSession(userId: string, returnUrl: string): Promise<string> {
  const user: any = await UserModel.findById(userId).select("stripeCustomerId").lean();
  if (!user?.stripeCustomerId) {
    throw new AppError("You don't have a Stripe billing account yet.", 400);
  }
  const s = getStripe();
  const session = await s.billingPortal.sessions.create({
    customer: user.stripeCustomerId, return_url: returnUrl,
  });
  return session.url;
}
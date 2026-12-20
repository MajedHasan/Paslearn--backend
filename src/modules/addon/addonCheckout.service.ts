// src/modules/addon/addonCheckout.service.ts
import Stripe from "stripe";
import { AddonModel, AddonPurchaseModel } from "./addon.model";
import { recordPurchase } from "./addonPurchase.service";
import SubscriptionModel from "../subscription/subscription.model";
import { AppError } from "../../utils/appError";
import { invalidateUserCache } from "../featureAccess/featureCache";

let stripe: Stripe | null = null;
function getStripe(): Stripe {
  if (!stripe) {
    const key = process.env.STRIPE_SECRET_KEY;
    if (!key) throw new AppError("STRIPE_SECRET_KEY not configured", 500);
    stripe = new Stripe(key);
  }
  return stripe;
}

export interface AddonCheckoutResponse {
  clientSecret: string;
  paymentIntentId: string;
  publishableKey: string;
  amount: number;
  currency: string;
}

/**
 * Create a PaymentIntent for an addon purchase.
 * v1: one-time payment for ALL billing cycles. Monthly/yearly addons get an
 * endDate on the purchase record; teacher re-purchases at expiry.
 *
 * ⭐ Requires an active subscription — prevents orphaned addons.
 */
export async function createAddonPaymentIntent(params: {
  userId: string;
  addonId: string;
}): Promise<AddonCheckoutResponse> {
  const addon: any = await AddonModel.findById(params.addonId);
  if (!addon) throw new AppError("Addon not found", 404);
  if (!addon.isActive) throw new AppError("Addon is not available", 400);
  if (addon.price.amount <= 0) {
    throw new AppError("Free addons do not require checkout — contact support to provision.", 400);
  }

  // ⭐ Addons require an active subscription — prevents future orphans.
  const activeSub = await SubscriptionModel.findOne({
    user: params.userId,
    $or: [
      { status: { $in: ["trialing", "active", "past_due"] } },
      { status: "canceled", currentPeriodEnd: { $gt: new Date() } },
    ],
  });
  if (!activeSub) {
    throw new AppError(
      "You need an active subscription to purchase addons. Subscribe to a plan first, then add extras.",
      400
    );
  }

  // Pre-purchase limit check
  const existingCount = await AddonPurchaseModel.countDocuments({
    user: params.userId,
    addon: params.addonId,
    status: "active",
  });
  if (addon.maxPurchases > 0 && existingCount >= addon.maxPurchases) {
    throw new AppError(
      `You've reached the maximum of ${addon.maxPurchases} active purchase(s) of this addon.`,
      400
    );
  }

  const s = getStripe();
  const intent = await s.paymentIntents.create({
    amount: Math.round(addon.price.amount * 100),
    currency: addon.price.currency.toLowerCase(),
    automatic_payment_methods: { enabled: true },
    metadata: {
      type: "addon",
      addonId: String(addon._id),
      userId: params.userId,
      billingCycle: addon.price.billingCycle,
    },
    description: `Paslearn addon — ${addon.name}`,
  });

  if (!intent.client_secret) {
    throw new AppError("Stripe did not return a client secret for this addon", 500);
  }

  return {
    clientSecret: intent.client_secret,
    paymentIntentId: intent.id,
    publishableKey:
      process.env.STRIPE_PUBLISHABLE_KEY ||
      process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY ||
      "",
    amount: addon.price.amount,
    currency: addon.price.currency,
  };
}

/**
 * Idempotent finalization. Called from:
 *   - the webhook (payment_intent.succeeded)
 *   - the frontend verify fallback (POST /addons/purchases/verify)
 */
export async function finalizeAddonPurchase(
  paymentIntentId: string,
  rawPI?: any
): Promise<{ purchaseId: string; alreadyExists: boolean }> {
  const existing = await AddonPurchaseModel.findOne({
    providerPaymentRef: paymentIntentId,
  }).lean();
  if (existing) {
    return { purchaseId: String((existing as any)._id), alreadyExists: true };
  }

  const s = getStripe();
  const pi: any =
    rawPI && rawPI.status === "succeeded"
      ? rawPI
      : await s.paymentIntents.retrieve(paymentIntentId);

  if (pi.status !== "succeeded") {
    throw new AppError(
      `Cannot finalize addon — PaymentIntent status is "${pi.status}"`,
      400
    );
  }

  const meta = pi.metadata || {};
  if (meta.type !== "addon" || !meta.addonId || !meta.userId) {
    throw new AppError("PaymentIntent is not an addon purchase", 400);
  }

  const purchase = await recordPurchase({
    userId: meta.userId,
    addonId: meta.addonId,
    pricePaid: pi.amount / 100,
    currency: (pi.currency || "usd").toUpperCase(),
  });

  await AddonPurchaseModel.updateOne(
    { _id: (purchase as any)._id },
    { $set: { providerPaymentRef: paymentIntentId } }
  );

  invalidateUserCache(meta.userId);
  return { purchaseId: String((purchase as any)._id), alreadyExists: false };
}

/**
 * Frontend verify endpoint — fallback when webhook is delayed.
 */
export async function verifyAddonPayment(params: {
  userId: string;
  paymentIntentId: string;
}): Promise<{ purchaseId: string; alreadyExists: boolean }> {
  const s = getStripe();
  const pi: any = await s.paymentIntents.retrieve(params.paymentIntentId);

  if (pi.metadata?.userId !== params.userId) {
    throw new AppError("PaymentIntent does not belong to this user", 403);
  }
  if (pi.metadata?.type !== "addon") {
    throw new AppError("PaymentIntent is not an addon", 400);
  }

  return finalizeAddonPurchase(params.paymentIntentId, pi);
}
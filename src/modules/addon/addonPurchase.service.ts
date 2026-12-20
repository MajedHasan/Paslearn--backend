// src/modules/addon/addonPurchase.service.ts
import Stripe from "stripe";
import { AddonModel, AddonPurchaseModel } from "./addon.model";
import { IAddonPurchase } from "./addon.interface";
import { buildAddonSnapshot } from "./addon.service";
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
// Record purchase
// ═══════════════════════════════════════════════════════════════

export async function recordPurchase(params: {
  userId: string;
  addonId: string;
  orderId?: string;
  pricePaid: number;
  currency: string;
  providerSubscriptionId?: string;
}): Promise<IAddonPurchase> {
  const addon: any = await AddonModel.findById(params.addonId);
  if (!addon) throw new AppError("Addon not found", 404);
  if (!addon.isActive) throw new AppError("Addon is not available", 400);

  const existingCount = await AddonPurchaseModel.countDocuments({
    user: params.userId,
    addon: params.addonId,
    status: "active",
  });

  if (addon.maxPurchases > 0 && existingCount >= addon.maxPurchases) {
    throw new AppError(
      `You've reached the maximum of ${addon.maxPurchases} purchase(s) for this addon`,
      400
    );
  }

  const purchaseNumber = existingCount + 1;

  let endDate: Date | undefined;
  if (addon.price.billingCycle === "monthly") {
    endDate = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);
  } else if (addon.price.billingCycle === "yearly") {
    endDate = new Date(Date.now() + 365 * 24 * 60 * 60 * 1000);
  }

  const purchase = await AddonPurchaseModel.create({
    user: params.userId,
    addon: params.addonId,
    order: params.orderId,
    purchaseNumber,
    status: "active",
    addonSnapshot: buildAddonSnapshot(addon),
    startDate: new Date(),
    endDate,
    autoRenew: addon.price.billingCycle === "monthly" || addon.price.billingCycle === "yearly",
    pricePaid: params.pricePaid,
    currency: params.currency,
    providerSubscriptionId: params.providerSubscriptionId,
  });

  return purchase;
}

// ═══════════════════════════════════════════════════════════════
// Listing
// ═══════════════════════════════════════════════════════════════

export async function listUserAddonPurchases(userId: string) {
  return AddonPurchaseModel.find({ user: userId })
    .populate("addon")
    .sort({ createdAt: -1 })
    .lean();
}

export async function listActiveUserAddonPurchases(userId: string) {
  return AddonPurchaseModel.find({ user: userId, status: "active" })
    .populate("addon")
    .sort({ createdAt: -1 })
    .lean();
}

export async function cancelPurchase(purchaseId: string, userId: string) {
  const purchase = await AddonPurchaseModel.findOne({ _id: purchaseId, user: userId });
  if (!purchase) throw new AppError("Purchase not found", 404);
  purchase.status = "canceled";
  await purchase.save();
  return purchase.toObject();
}

// ═══════════════════════════════════════════════════════════════
// ⭐ Expire all active addons for a user
// Called from SubscriptionLifecycle.expire(). Idempotent.
// ═══════════════════════════════════════════════════════════════

export async function expireAddonsForUser(
  userId: string,
  reason: string
): Promise<{ expired: number }> {
  const result = await AddonPurchaseModel.updateMany(
    { user: userId, status: "active" },
    {
      $set: {
        status: "expired",
        expiredAt: new Date(),
        expiredReason: reason,
      },
    }
  );

  if (result.modifiedCount > 0) {
    invalidateUserCache(userId);
    console.log(
      `[addon.expire] expired ${result.modifiedCount} addon(s) for user ${userId} (${reason})`
    );
  }

  return { expired: result.modifiedCount };
}

// ═══════════════════════════════════════════════════════════════
// ⭐ Refund all active addons for a user via Stripe
// Called from the admin refund flow when "refund addons" is checked.
// Best-effort per purchase — one failure doesn't block others.
// ═══════════════════════════════════════════════════════════════

export interface RefundAddonsResult {
  refunded: number;
  failed: number;
  totalRefunded: number;
  currency: string;
  errors: string[];
}

export async function refundAllActiveAddonsForUser(
  userId: string,
  adminId: string,
  reason: string
): Promise<RefundAddonsResult> {
  const purchases: any[] = await AddonPurchaseModel.find({
    user: userId,
    status: "active",
  });

  if (purchases.length === 0) {
    return { refunded: 0, failed: 0, totalRefunded: 0, currency: "USD", errors: [] };
  }

  const s = getStripe();
  let refunded = 0;
  let failed = 0;
  let totalRefunded = 0;
  let currency = "USD";
  const errors: string[] = [];

  for (const purchase of purchases) {
    if (!purchase.providerPaymentRef) {
      errors.push(
        `Addon "${purchase.addonSnapshot?.name || purchase._id}": no Stripe payment reference — refund manually via Stripe Dashboard`
      );
      failed++;
      continue;
    }

    try {
      const refund = await s.refunds.create({
        payment_intent: purchase.providerPaymentRef,
        amount: Math.round(purchase.pricePaid * 100),
        reason: "requested_by_customer",
      });

      purchase.status = "refunded";
      purchase.refundedAt = new Date();
      purchase.refundProviderRef = refund.id;
      purchase.refundReason = reason;
      await purchase.save();

      refunded++;
      totalRefunded += purchase.pricePaid;
      currency = purchase.currency || currency;

      console.log(
        `[addon.refund] ✓ ${purchase.addonSnapshot?.name} → ${refund.id} ($${purchase.pricePaid})`
      );
    } catch (err: any) {
      errors.push(
        `Addon "${purchase.addonSnapshot?.name || purchase._id}": ${err?.message || "refund failed"}`
      );
      failed++;
      console.error(`[addon.refund] ✗ purchase ${purchase._id}:`, err?.message);
    }
  }

  if (refunded > 0) invalidateUserCache(userId);

  return {
    refunded,
    failed,
    totalRefunded: Math.round(totalRefunded * 100) / 100,
    currency,
    errors,
  };
}

// ═══════════════════════════════════════════════════════════════
// ⭐ Get refundable addons for a user (for the admin refund modal)
// ═══════════════════════════════════════════════════════════════

export async function getRefundableAddonsForUser(userId: string): Promise<{
  count: number;
  refundableCount: number;
  totalAmount: number;
  currency: string;
  addons: Array<{
    _id: string;
    name: string;
    pricePaid: number;
    currency: string;
    hasStripeRef: boolean;
  }>;
}> {
  const purchases: any[] = await AddonPurchaseModel.find({
    user: userId,
    status: "active",
  }).lean();

  const addons = purchases.map((p: any) => ({
    _id: String(p._id),
    name: p.addonSnapshot?.name || "Addon",
    pricePaid: p.pricePaid,
    currency: p.currency,
    hasStripeRef: !!p.providerPaymentRef,
  }));

  const totalAmount = addons.reduce((sum, a) => sum + a.pricePaid, 0);
  const refundableCount = addons.filter((a) => a.hasStripeRef).length;

  return {
    count: addons.length,
    refundableCount,
    totalAmount: Math.round(totalAmount * 100) / 100,
    currency: addons[0]?.currency || "USD",
    addons,
  };
}
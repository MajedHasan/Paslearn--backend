// src/modules/affiliate/affiliate.service.ts
import { AffiliateProfileModel, CommissionModel } from "./affiliate.model";
import { ICommissionPolicy } from "../product/product.interface";
import { Types } from "mongoose";

// ═══════════════════════════════════════════════════════════════
// Shared reversal — correct for both pending and approved states
// ═══════════════════════════════════════════════════════════════

async function reverseOne(c: any): Promise<void> {
  const wasPending = c.status === "pending";
  const wasApproved = c.status === "approved";
  if (!wasPending && !wasApproved) return;   // already paid/reversed → skip

  c.status = "reversed";
  await c.save();

  if (wasPending) {
    await AffiliateProfileModel.updateOne(
      { user: c.affiliate },
      { $inc: { totalPending: -c.amount, totalEarned: -c.amount } }
    );
  } else if (wasApproved) {
    await AffiliateProfileModel.updateOne(
      { user: c.affiliate },
      { $inc: { totalAvailable: -c.amount, totalEarned: -c.amount } }
    );
  }
}

export const affiliateService = {
  async findByCode(code: string) {
    return AffiliateProfileModel.findOne({ referralCode: code, status: "active" });
  },

  // ═════════════════════════════════════════════════════════════
  // Order-based commission (existing behaviour, unchanged)
  // ═════════════════════════════════════════════════════════════
  async recordCommission(params: {
    affiliateCode: string;
    order: string | Types.ObjectId;
    orderItemId: string | Types.ObjectId;
    product: string | Types.ObjectId;
    teacher: string | Types.ObjectId;
    policy: ICommissionPolicy;
    basePrice: number;
    currency: string;
  }) {
    const profile = await this.findByCode(params.affiliateCode);
    if (!profile) return null;

    const amount =
      params.policy.valueType === "percent"
        ? Math.round((params.basePrice * params.policy.value) / 100 * 100) / 100
        : Math.min(params.policy.value, params.basePrice);

    if (amount <= 0) return null;

    const HOLD_DAYS = parseInt(process.env.AFFILIATE_HOLD_DAYS || "7");
    const holdUntil = new Date(Date.now() + HOLD_DAYS * 86_400_000);

    const commission = await CommissionModel.create({
      affiliate: profile.user,
      affiliateCode: params.affiliateCode,
      sourceType: "order",
      product: params.product,
      order: params.order,
      orderItem: params.orderItemId,
      teacher: params.teacher,
      type: params.policy.type,
      valueType: params.policy.valueType,
      value: params.policy.value,
      amount,
      currency: params.currency,
      holdUntil,
      periodStart: new Date(),
      occurrenceNumber: 1,
      isFinal: params.policy.type === "one_time" ||
        (params.policy.duration === "fixed_months" && (params.policy.durationMonths || 1) <= 1),
      status: "pending",
    });

    await AffiliateProfileModel.updateOne(
      { _id: profile._id },
      { $inc: { totalEarned: amount, totalPending: amount } }
    );

    return commission;
  },

  // ═════════════════════════════════════════════════════════════
  // ⭐ Subscription commission
  // Called from the Stripe webhook on invoice.paid (create + cycle).
  // ═════════════════════════════════════════════════════════════
  async recordSubscriptionCommission(params: {
    subscriptionId: string | Types.ObjectId;
    subscriptionInvoiceId: string | Types.ObjectId;
    affiliateCode: string;
    subscriberUserId: string | Types.ObjectId;
    planId: string | Types.ObjectId;
    planCommissionPolicy?: ICommissionPolicy | null;
    amount: number;
    currency: string;
    invoiceReason: "subscription_create" | "subscription_cycle" | "subscription_update";
    periodStart: Date;
    periodEnd: Date;
  }) {
    // Skip proration invoices — no commission on mid-cycle upgrades
    if (params.invoiceReason === "subscription_update") return null;

    const profile = await this.findByCode(params.affiliateCode);
    if (!profile) return null;

    // Self-referral guard
    if (String(profile.user) === String(params.subscriberUserId)) return null;

    const policy = params.planCommissionPolicy;
    if (!policy || !policy.enabled || policy.value <= 0) return null;

    // How many commissions already exist for this subscription?
    const priorCount = await CommissionModel.countDocuments({
      affiliate: profile.user,
      subscription: params.subscriptionId,
      status: { $ne: "reversed" },
    });
    const occurrenceNumber = priorCount + 1;

    // One-time: only first payment earns
    if (policy.type === "one_time" && occurrenceNumber > 1) return null;

    // Fixed-months: stop after N payments
    if (policy.duration === "fixed_months") {
      const limit = policy.durationMonths || 1;
      if (occurrenceNumber > limit) return null;
    }

    // Compute amount
    const amount =
      policy.valueType === "percent"
        ? Math.round((params.amount * policy.value) / 100 * 100) / 100
        : Math.min(policy.value, params.amount);

    if (amount <= 0) return null;

    const isFinal =
      policy.type === "one_time" ||
      (policy.duration === "fixed_months" && occurrenceNumber >= (policy.durationMonths || 1));

    const HOLD_DAYS = parseInt(process.env.AFFILIATE_HOLD_DAYS || "7");
    const holdUntil = new Date(Date.now() + HOLD_DAYS * 86_400_000);

    const commission = await CommissionModel.create({
      affiliate: profile.user,
      affiliateCode: params.affiliateCode,
      sourceType: "subscription",
      subscription: params.subscriptionId,
      subscriptionInvoice: params.subscriptionInvoiceId,
      plan: params.planId,
      teacher: null,
      type: policy.type,
      valueType: policy.valueType,
      value: policy.value,
      amount,
      currency: params.currency,
      holdUntil,
      periodStart: params.periodStart,
      periodEnd: params.periodEnd,
      occurrenceNumber,
      isFinal,
      status: "pending",
    });

    await AffiliateProfileModel.updateOne(
      { _id: profile._id },
      { $inc: { totalEarned: amount, totalPending: amount } }
    );

    console.log(
      `[affiliate] recorded subscription commission ${commission._id} ` +
      `(${amount} ${params.currency}, occurrence #${occurrenceNumber}) ` +
      `for sub ${params.subscriptionId}`
    );

    return commission;
  },

  // ═════════════════════════════════════════════════════════════
  // Reversals
  // ═════════════════════════════════════════════════════════════

  /**
   * Reverse all commissions tied to an order (refund/cancel).
   * Fixed in this version: respects whether the commission was
   * pending (decrement pending) or approved (decrement available).
   */
  async reverseForOrder(orderId: string | Types.ObjectId) {
    const commissions = await CommissionModel.find({
      order: orderId,
      status: { $in: ["pending", "approved"] },
    });
    for (const c of commissions) {
      await reverseOne(c);
    }
    return commissions.length;
  },

  /**
   * ⭐ Reverse only the commission(s) tied to a specific subscription invoice.
   * Later renewals are untouched — they keep their earnings.
   */
  async reverseForSubscriptionInvoice(invoiceId: string | Types.ObjectId) {
    const commissions = await CommissionModel.find({
      subscriptionInvoice: invoiceId,
      status: { $in: ["pending", "approved"] },
    });
    for (const c of commissions) {
      await reverseOne(c);
    }
    if (commissions.length > 0) {
      console.log(
        `[affiliate] reversed ${commissions.length} commission(s) for invoice ${invoiceId}`
      );
    }
    return commissions.length;
  },
};
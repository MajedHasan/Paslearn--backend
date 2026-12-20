// src/modules/subscription/subscriptionAdminOps.service.ts
import Stripe from "stripe";
import SubscriptionModel from "./subscription.model";
import SubscriptionInvoiceModel from "./subscriptionInvoice.model";
import { SubscriptionLifecycle } from "./subscription.lifecycle";
import {
  cancelStripeAtPeriodEnd,
  cancelStripeNow,
  releaseStripeSchedule,
} from "./subscriptionCheckout.service";
import {
  refundAllActiveAddonsForUser,
  getRefundableAddonsForUser,
} from "../addon/addonPurchase.service";
import { affiliateService } from "../affiliate/affiliate.service";
import { invalidateUserCache } from "../featureAccess/featureCache";
import { AppError } from "../../utils/appError";
import { Types } from "mongoose";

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
// Refund-target resolution across Stripe API versions
// ═══════════════════════════════════════════════════════════════

interface RefundTarget {
  paymentIntent?: string;
  charge?: string;
}

interface RefundDiagnostic {
  invoiceId: string;
  internalInvoiceId: string;
  storedProviderPaymentRef?: string | null;
  stripeInvoice?: {
    id: string;
    status: string;
    amountPaid: number;
    amountDue: number;
    amountRemaining: number;
    customerId: string | null;
    created: number;
    hasCharge: boolean;
    chargeId: string | null;
    hasPaymentIntent: boolean;
    paymentIntentId: string | null;
    hasPaymentsList: boolean;
    paymentsCount: number;
  };
  matchedVia?: string;
  errors: string[];
}

function toId(v: any): string | undefined {
  if (!v) return undefined;
  if (typeof v === "string") return v;
  if (typeof v === "object" && v.id) return String(v.id);
  return undefined;
}

async function resolveRefundTarget(
  s: Stripe,
  invoiceId: string,
  internalInvoiceId: string,
  storedPaymentRef?: string | null
): Promise<{ target: RefundTarget | null; diagnostic: RefundDiagnostic }> {
  const diag: RefundDiagnostic = {
    invoiceId,
    internalInvoiceId,
    storedProviderPaymentRef: storedPaymentRef || null,
    errors: [],
  };

  if (storedPaymentRef) {
    if (storedPaymentRef.startsWith("pi_")) {
      return { target: { paymentIntent: storedPaymentRef }, diagnostic: { ...diag, matchedVia: "stored.providerPaymentRef" } };
    }
    if (storedPaymentRef.startsWith("ch_")) {
      return { target: { charge: storedPaymentRef }, diagnostic: { ...diag, matchedVia: "stored.providerPaymentRef" } };
    }
    diag.errors.push(`storedProviderPaymentRef has unknown prefix: ${storedPaymentRef.slice(0, 8)}`);
  }

  let inv: any = null;
  try {
    inv = await s.invoices.retrieve(invoiceId, {
      expand: ["charge", "payment_intent"],
    });
  } catch (e: any) {
    diag.errors.push(`retrieve+expand failed: ${e?.message}`);
    try {
      inv = await s.invoices.retrieve(invoiceId);
    } catch (e2: any) {
      diag.errors.push(`retrieve plain failed: ${e2?.message}`);
      return { target: null, diagnostic: diag };
    }
  }

  diag.stripeInvoice = {
    id: inv.id,
    status: inv.status,
    amountPaid: inv.amount_paid,
    amountDue: inv.amount_due,
    amountRemaining: inv.amount_remaining,
    customerId: toId(inv.customer) || null,
    created: inv.created,
    hasCharge: !!inv.charge,
    chargeId: toId(inv.charge) || null,
    hasPaymentIntent: !!inv.payment_intent,
    paymentIntentId: toId(inv.payment_intent) || null,
    hasPaymentsList: Array.isArray(inv.payments?.data),
    paymentsCount: inv.payments?.data?.length || 0,
  };

  const directPI = toId(inv.payment_intent);
  if (directPI) return { target: { paymentIntent: directPI }, diagnostic: { ...diag, matchedVia: "invoice.payment_intent" } };

  const directCharge = toId(inv.charge);
  if (directCharge) return { target: { charge: directCharge }, diagnostic: { ...diag, matchedVia: "invoice.charge" } };

  for (const p of inv.payments?.data || []) {
    const pi = toId(p.payment?.payment_intent);
    const ch = toId(p.payment?.charge);
    if (pi) return { target: { paymentIntent: pi }, diagnostic: { ...diag, matchedVia: "invoice.payments[].payment.payment_intent" } };
    if (ch) return { target: { charge: ch }, diagnostic: { ...diag, matchedVia: "invoice.payments[].payment.charge" } };
  }

  try {
    const listAny: any = (s.invoices as any).payments;
    if (listAny?.list) {
      const list = await listAny.list(invoiceId, {
        limit: 20,
        expand: ["data.payment.payment_intent", "data.payment.charge"],
      });
      for (const p of list?.data || []) {
        const pi = toId(p.payment?.payment_intent);
        const ch = toId(p.payment?.charge);
        if (pi) return { target: { paymentIntent: pi }, diagnostic: { ...diag, matchedVia: "invoices.payments.list → payment_intent" } };
        if (ch) return { target: { charge: ch }, diagnostic: { ...diag, matchedVia: "invoices.payments.list → charge" } };
      }
    } else {
      diag.errors.push("s.invoices.payments.list not available in this SDK");
    }
  } catch (e: any) {
    diag.errors.push(`invoices.payments.list failed: ${e?.message}`);
  }

  const customerId = diag.stripeInvoice.customerId;
  const expectedAmount = inv.amount_paid || inv.amount_due;
  const fromTs = inv.created - 600;
  const toTs = inv.created + 86400;

  if (customerId && expectedAmount > 0) {
    try {
      const charges = await s.charges.list({ customer: customerId, limit: 100 });
      for (const ch of charges.data) {
        if (ch.status !== "succeeded") continue;
        if (ch.amount !== expectedAmount) continue;
        if (ch.created < fromTs || ch.created > toTs) continue;
        return { target: { charge: ch.id }, diagnostic: { ...diag, matchedVia: "charges.list (customer+amount+date)" } };
      }
      diag.errors.push(`charges.list returned ${charges.data.length} charge(s) but none matched amount=${expectedAmount}`);
    } catch (e: any) {
      diag.errors.push(`charges.list failed: ${e?.message}`);
    }

    try {
      const pis = await s.paymentIntents.list({ customer: customerId, limit: 100 });
      for (const pi of pis.data) {
        if (pi.status !== "succeeded") continue;
        if (pi.amount !== expectedAmount) continue;
        if (pi.created < fromTs || pi.created > toTs) continue;
        return { target: { paymentIntent: pi.id }, diagnostic: { ...diag, matchedVia: "paymentIntents.list (customer+amount+date)" } };
      }
      diag.errors.push(`paymentIntents.list returned ${pis.data.length} PI(s) but none matched amount=${expectedAmount}`);
    } catch (e: any) {
      diag.errors.push(`paymentIntents.list failed: ${e?.message}`);
    }
  } else {
    diag.errors.push("cannot search by customer: missing customerId or expectedAmount <= 0");
  }

  return { target: null, diagnostic: diag };
}

// ═══════════════════════════════════════════════════════════════
// Diagnostic + refundable addons
// ═══════════════════════════════════════════════════════════════

export async function diagnoseRefundTarget(invoiceId: string) {
  const invoice: any = await SubscriptionInvoiceModel.findById(invoiceId);
  if (!invoice) throw new AppError("Invoice not found", 404);
  if (invoice.provider !== "stripe") {
    throw new AppError(`Invoice provider is ${invoice.provider}, not stripe`, 400);
  }
  if (!invoice.providerInvoiceId) {
    throw new AppError("Invoice has no providerInvoiceId", 400);
  }
  const s = getStripe();
  const { target, diagnostic } = await resolveRefundTarget(
    s,
    invoice.providerInvoiceId,
    String(invoice._id),
    invoice.providerPaymentRef
  );
  return { target, diagnostic };
}

export async function getRefundableAddonsForSubscription(
  subscriptionId: string
): Promise<Awaited<ReturnType<typeof getRefundableAddonsForUser>>> {
  const sub: any = await SubscriptionModel.findById(subscriptionId).lean();
  if (!sub) throw new AppError("Subscription not found", 404);
  return getRefundableAddonsForUser(String(sub.user));
}

// ═══════════════════════════════════════════════════════════════
// Refund an invoice
// ═══════════════════════════════════════════════════════════════

export interface RefundInvoiceInput {
  invoiceId: string;
  adminId: string;
  amount?: number;
  reason: string;
  cancelSubscription?: boolean;
  refundAddons?: boolean;
  paymentIntentId?: string;
  chargeId?: string;
}

export interface RefundInvoiceResult {
  invoiceId: string;
  refundedAmount: number;
  providerRef: string;
  subscriptionCancelled: boolean;
  matchedVia: string;
  addonsRefunded: number;
  addonsFailed: number;
  addonRefundAmount: number;
  addonErrors: string[];
  commissionsReversed: number;   // ⭐ NEW
}

export async function refundInvoice(
  input: RefundInvoiceInput
): Promise<RefundInvoiceResult> {
  if (!input.reason || input.reason.trim().length < 5) {
    throw new AppError("Refund reason is required (min 5 characters)", 400);
  }

  const invoice: any = await SubscriptionInvoiceModel.findById(input.invoiceId);
  if (!invoice) throw new AppError("Invoice not found", 404);
  if (invoice.status === "refunded") {
    throw new AppError("Invoice is already refunded", 400);
  }
  if (invoice.status !== "paid") {
    throw new AppError(
      `Cannot refund an invoice with status "${invoice.status}"`,
      400
    );
  }
  if (invoice.provider !== "stripe") {
    throw new AppError(
      `Refunds for ${invoice.provider} invoices must be handled via the ${invoice.provider} dashboard.`,
      400
    );
  }
  if (!invoice.providerInvoiceId) {
    throw new AppError("Invoice is missing its Stripe invoice ID", 500);
  }

  const refundAmount = input.amount ?? invoice.amountPaid ?? invoice.amount;
  if (refundAmount <= 0) throw new AppError("Refund amount must be positive", 400);
  if (refundAmount > invoice.amountPaid) {
    throw new AppError(
      `Refund amount (${refundAmount}) exceeds amount paid (${invoice.amountPaid})`,
      400
    );
  }

  const s = getStripe();

  let target: RefundTarget;
  let matchedVia: string;

  if (input.paymentIntentId) {
    if (!input.paymentIntentId.startsWith("pi_")) {
      throw new AppError("paymentIntentId must start with 'pi_'", 400);
    }
    target = { paymentIntent: input.paymentIntentId };
    matchedVia = "admin.manual.payment_intent";
  } else if (input.chargeId) {
    if (!input.chargeId.startsWith("ch_")) {
      throw new AppError("chargeId must start with 'ch_'", 400);
    }
    target = { charge: input.chargeId };
    matchedVia = "admin.manual.charge";
  } else {
    const resolved = await resolveRefundTarget(
      s,
      invoice.providerInvoiceId,
      String(invoice._id),
      invoice.providerPaymentRef
    );
    if (!resolved.target) {
      console.error(
        "[refundInvoice] could not resolve payment reference",
        JSON.stringify(resolved.diagnostic, null, 2)
      );
      throw new AppError(
        `Could not find the Stripe payment for this invoice. Diagnostic: ${JSON.stringify(resolved.diagnostic).slice(0, 600)}. You can also paste the payment_intent (pi_...) or charge (ch_...) ID manually.`,
        400
      );
    }
    target = resolved.target;
    matchedVia = resolved.diagnostic.matchedVia || "unknown";
  }

  const refundParams: any = {
    amount: Math.round(refundAmount * 100),
    reason: "requested_by_customer",
  };
  if (target.paymentIntent) refundParams.payment_intent = target.paymentIntent;
  else if (target.charge) refundParams.charge = target.charge;

  let refund: Stripe.Refund;
  try {
    refund = await s.refunds.create(refundParams as Stripe.RefundCreateParams);
  } catch (err: any) {
    console.error("[refundInvoice] refunds.create failed", {
      message: err?.message,
      type: err?.type,
      code: err?.code,
      target,
    });
    throw new AppError(
      `Stripe refund failed: ${err?.message || "unknown error"}`,
      500
    );
  }

  const isFullRefund = refundAmount >= invoice.amountPaid;
  invoice.status = isFullRefund ? "refunded" : "paid";
  invoice.refundedAt = new Date();
  invoice.refundedAmount = (invoice.refundedAmount || 0) + refundAmount;
  invoice.refundedBy = new Types.ObjectId(input.adminId);
  invoice.refundReason = input.reason.trim();
  invoice.refundProviderRef = refund.id;
  if (!invoice.providerPaymentRef) {
    invoice.providerPaymentRef = target.paymentIntent || target.charge;
  }
  await invoice.save();

  // ⭐ Reverse affiliate commissions tied to this specific invoice
  let commissionsReversed = 0;
  try {
    commissionsReversed = await affiliateService.reverseForSubscriptionInvoice(
      String(invoice._id)
    );
  } catch (err: any) {
    console.error("[refundInvoice] commission reversal failed:", err?.message);
  }

  // Refund addons
  let addonsRefunded = 0;
  let addonsFailed = 0;
  let addonRefundAmount = 0;
  const addonErrors: string[] = [];

  if (input.refundAddons) {
    try {
      const addonResult = await refundAllActiveAddonsForUser(
        String(invoice.user),
        input.adminId,
        `Subscription refunded: ${input.reason.trim()}`
      );
      addonsRefunded = addonResult.refunded;
      addonsFailed = addonResult.failed;
      addonRefundAmount = addonResult.totalRefunded;
      addonErrors.push(...addonResult.errors);
    } catch (err: any) {
      addonErrors.push(`Addon refund batch failed: ${err?.message}`);
      addonsFailed++;
      console.error("[refundInvoice] addon refund batch failed:", err?.message);
    }
  }

  // Cancel subscription if requested
  let subscriptionCancelled = false;
  if (input.cancelSubscription) {
    const sub = await SubscriptionModel.findById(invoice.subscription);
    if (sub && sub.status !== "expired") {
      if ((sub as any).stripeSubscriptionId) {
        await releaseStripeSchedule((sub as any).stripeSubscriptionId).catch(() => {});
        await cancelStripeNow((sub as any).stripeSubscriptionId).catch((err) => {
          console.error("[refundInvoice] stripe cancel failed:", err?.message);
        });
      }
      await SubscriptionLifecycle.expire(sub, "refunded");
      invalidateUserCache(String(sub.user));
      subscriptionCancelled = true;
    }
  }

  invalidateUserCache(String(invoice.user));

  return {
    invoiceId: String(invoice._id),
    refundedAmount: refundAmount,
    providerRef: refund.id,
    subscriptionCancelled,
    matchedVia,
    addonsRefunded,
    addonsFailed,
    addonRefundAmount,
    addonErrors,
    commissionsReversed,
  };
}

// ═══════════════════════════════════════════════════════════════
// Retry payment
// ═══════════════════════════════════════════════════════════════

export async function retrySubscriptionPayment(subId: string): Promise<{
  success: boolean;
  message: string;
  invoiceId?: string;
}> {
  const sub: any = await SubscriptionModel.findById(subId);
  if (!sub) throw new AppError("Subscription not found", 404);
  if (sub.status !== "past_due") {
    throw new AppError(
      `Can only retry past_due subscriptions (current: ${sub.status})`,
      400
    );
  }
  if (!sub.stripeSubscriptionId) {
    throw new AppError("Retry only available for Stripe-backed subscriptions", 400);
  }

  const s = getStripe();
  const invoices = await s.invoices.list({
    subscription: sub.stripeSubscriptionId,
    status: "open",
    limit: 5,
  });

  if (invoices.data.length === 0) {
    throw new AppError(
      "No open invoices to retry. The sub may need a new billing cycle or manual intervention.",
      400
    );
  }

  const latest = invoices.data[0];

  try {
    const paid = await s.invoices.pay(latest.id);
    if (paid.status === "paid") {
      try {
        await SubscriptionLifecycle.retrySucceeded(sub);
      } catch (err: any) {
        if (!String(err?.message || "").includes("Cannot transition")) {
          console.error("[retryPayment] local activate failed:", err?.message);
        }
      }
      invalidateUserCache(String(sub.user));
      return {
        success: true,
        message: "Payment succeeded — subscription is active",
        invoiceId: paid.id,
      };
    }
    return {
      success: false,
      message: `Payment status: ${paid.status}`,
      invoiceId: paid.id,
    };
  } catch (err: any) {
    if (err?.type === "StripeCardError") {
      await SubscriptionModel.updateOne(
        { _id: sub._id },
        {
          $inc: { dunningAttempts: 1 },
          $set: { lastPaymentAttemptAt: new Date() },
        }
      );
      return {
        success: false,
        message: err.message || "Payment failed",
        invoiceId: latest.id,
      };
    }
    throw new AppError(
      `Stripe retry failed: ${err?.message || "unknown"}`,
      500
    );
  }
}

// ═══════════════════════════════════════════════════════════════
// Extend grace
// ═══════════════════════════════════════════════════════════════

export async function extendGracePeriod(
  subId: string,
  days: number
): Promise<{ extendedUntil: Date }> {
  if (days < 1 || days > 90) {
    throw new AppError("Grace extension must be between 1 and 90 days", 400);
  }

  const sub: any = await SubscriptionModel.findById(subId);
  if (!sub) throw new AppError("Subscription not found", 404);
  if (sub.status !== "past_due") {
    throw new AppError(
      `Can only extend grace on past_due subscriptions (current: ${sub.status})`,
      400
    );
  }

  const baseDate =
    sub.gracePeriodOverrideUntil && new Date(sub.gracePeriodOverrideUntil) > new Date()
      ? new Date(sub.gracePeriodOverrideUntil)
      : new Date();
  const extendedUntil = new Date(baseDate.getTime() + days * 86_400_000);

  sub.gracePeriodOverrideUntil = extendedUntil;
  await sub.save();
  invalidateUserCache(String(sub.user));

  return { extendedUntil };
}

// ═══════════════════════════════════════════════════════════════
// Bulk actions
// ═══════════════════════════════════════════════════════════════

export type BulkAction = "cancel" | "expire" | "retry";

export interface BulkActionInput {
  ids: string[];
  action: BulkAction;
  adminId: string;
  reason?: string;
}

export interface BulkActionResult {
  action: BulkAction;
  total: number;
  succeeded: number;
  failed: Array<{ id: string; error: string }>;
}

export async function bulkAction(input: BulkActionInput): Promise<BulkActionResult> {
  if (!input.ids?.length) throw new AppError("No subscription IDs provided", 400);
  if (input.ids.length > 100) {
    throw new AppError("Maximum 100 subscriptions per bulk action", 400);
  }
  if (!["cancel", "expire", "retry"].includes(input.action)) {
    throw new AppError("Invalid bulk action", 400);
  }

  let succeeded = 0;
  const failed: Array<{ id: string; error: string }> = [];

  for (const id of input.ids) {
    try {
      if (input.action === "cancel") {
        const sub: any = await SubscriptionModel.findById(id);
        if (!sub) throw new AppError("Subscription not found", 404);
        if (sub.status === "expired") throw new AppError("Already expired", 400);
        if (sub.status === "canceled") throw new AppError("Already canceled", 400);

        if (sub.stripeSubscriptionId) {
          await releaseStripeSchedule(sub.stripeSubscriptionId).catch(() => {});
          await cancelStripeAtPeriodEnd(sub.stripeSubscriptionId).catch((err) => {
            console.error(`[bulk.cancel] stripe failed for ${id}:`, err?.message);
          });
        }
        await SubscriptionLifecycle.cancelAtPeriodEnd(sub);
        invalidateUserCache(String(sub.user));
        succeeded++;
      } else if (input.action === "expire") {
        const sub: any = await SubscriptionModel.findById(id);
        if (!sub) throw new AppError("Subscription not found", 404);
        if (sub.status === "expired") throw new AppError("Already expired", 400);

        if (sub.stripeSubscriptionId) {
          await releaseStripeSchedule(sub.stripeSubscriptionId).catch(() => {});
          await cancelStripeNow(sub.stripeSubscriptionId).catch((err) => {
            console.error(`[bulk.expire] stripe failed for ${id}:`, err?.message);
          });
        }
        await SubscriptionLifecycle.expire(sub, "canceled_by_admin");
        invalidateUserCache(String(sub.user));
        succeeded++;
      } else if (input.action === "retry") {
        const result = await retrySubscriptionPayment(id);
        if (result.success) succeeded++;
        else {
          failed.push({ id, error: result.message });
        }
      }
    } catch (err: any) {
      failed.push({ id, error: err?.message || "Unknown error" });
    }
  }

  return {
    action: input.action,
    total: input.ids.length,
    succeeded,
    failed,
  };
}
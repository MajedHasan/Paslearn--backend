// src/modules/subscription/subscriptionVerify.service.ts
import Stripe from "stripe";
import SubscriptionModel from "./subscription.model";
import SubscriptionInvoiceModel from "./subscriptionInvoice.model";
import { SubscriptionLifecycle } from "./subscription.lifecycle";
import { createInvoice } from "./subscriptionInvoice.service";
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

/**
 * Backend-only fallback when a webhook is delayed or missed.
 * Queries Stripe directly and activates the local subscription + records
 * the invoice if Stripe says the first payment is confirmed.
 * Idempotent — safe to call multiple times. Safe alongside the webhook.
 */
export async function verifyStripeSubscription(
  subscriptionId: string,
  userId: string
): Promise<{ status: string; activated: boolean }> {
  // `let` — we may reassign after a race with the webhook
  let sub = await SubscriptionModel.findOne({ _id: subscriptionId, user: userId });
  if (!sub) throw new AppError("Subscription not found", 404);
  if (!sub.stripeSubscriptionId) {
    throw new AppError("Subscription is not Stripe-backed", 400);
  }

  // If already active/canceled/expired — nothing to do
  if (sub.status !== "pending" && sub.status !== "trialing") {
    return { status: sub.status, activated: false };
  }

  const s = getStripe();
  const stripeSub: any = await s.subscriptions.retrieve(sub.stripeSubscriptionId, {
    expand: ["latest_invoice"],
  });

  const stripeStatus = String(stripeSub.status);
  if (stripeStatus !== "active" && stripeStatus !== "trialing") {
    return { status: sub.status, activated: false };
  }

  const invoice: any = stripeSub.latest_invoice;
  const invoicePaid = !!invoice && (invoice.status === "paid" || invoice.paid === true);
  if (!invoicePaid) {
    return { status: sub.status, activated: false };
  }

  const item: any = stripeSub.items?.data?.[0];
  const periodStart = item
    ? new Date(item.current_period_start * 1000)
    : new Date();
  const periodEnd = item
    ? new Date(item.current_period_end * 1000)
    : new Date(Date.now() + 30 * 86_400_000);

  // Activate local sub — idempotent via try/catch (webhook might have beaten us)
  try {
    await SubscriptionLifecycle.activate(sub);
  } catch (err: any) {
    if (!String(err?.message || "").includes("Cannot transition")) throw err;
    // ⭐ Webhook raced us and already activated — refetch a clean doc.
    // (Replaces `.reload()` which TS refuses on the extended-Document type.)
    const fresh = await SubscriptionModel.findOne({ _id: subscriptionId, user: userId });
    if (!fresh) throw new AppError("Subscription disappeared during activation", 500);
    sub = fresh;
  }

  // Sync period to match Stripe exactly
  sub.currentPeriodStart = periodStart;
  sub.currentPeriodEnd = periodEnd;
  await sub.save();

  // Record invoice (idempotent via providerInvoiceId)
  const existing = invoice.id
    ? await SubscriptionInvoiceModel.findOne({ providerInvoiceId: invoice.id })
    : null;

  if (!existing && invoice.id) {
    await createInvoice({
      userId: String(sub.user),
      subscriptionId: String(sub._id),
      planId: String(sub.plan),
      amount: (invoice.amount_paid || 0) / 100,
      currency: (invoice.currency || "usd").toUpperCase(),
      reason: "subscription_create",
      periodStart,
      periodEnd,
      provider: "stripe",
      providerInvoiceId: invoice.id,
      status: "paid",
      paidAt: new Date((invoice.status_transitions?.paid_at || Date.now() / 1000) * 1000),
      metadata: { stripeSubscriptionId: sub.stripeSubscriptionId, source: "verify" },
    });
      
      // ⭐ Backfill payment ref so refunds work even when webhook fires later
    if (!existing) {
        // (existing = the record we just created via createInvoice)
        try {
            const s2 = new Stripe(process.env.STRIPE_SECRET_KEY!);
            const payList: any = await (s2 as any).invoicePayments?.list?.({
            invoice: invoice.id,
            limit: 5,
            });
            let paymentRef: string | undefined;
            for (const p of payList?.data || []) {
            const pi = typeof p?.payment?.payment_intent === "string"
                ? p.payment.payment_intent
                : p?.payment?.payment_intent?.id;
            if (pi) { paymentRef = pi; break; }
            const ch = typeof p?.payment?.charge === "string"
                ? p.payment.charge
                : p?.payment?.charge?.id;
            if (ch) { paymentRef = ch; break; }
            }
            if (paymentRef) {
            await SubscriptionInvoiceModel.updateOne(
                { providerInvoiceId: invoice.id },
                { $set: { providerPaymentRef: paymentRef } }
            );
            }
        } catch (err: any) {
            console.warn("[verify] payment-ref backfill failed:", err?.message);
        }
    }
  }

  invalidateUserCache(String(sub.user));
  return { status: "active", activated: true };
}
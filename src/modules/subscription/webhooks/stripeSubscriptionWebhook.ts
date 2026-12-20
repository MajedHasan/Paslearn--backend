// src/modules/subscription/webhooks/stripeSubscriptionWebhook.ts
import Stripe from "stripe";
import SubscriptionModel from "../subscription.model";
import PlanModel from "../../plan/plan.model";
import { SubscriptionLifecycle } from "../subscription.lifecycle";
import {
  createInvoice,
  markInvoiceFailed,
} from "../subscriptionInvoice.service";
import { reconcileLocalPlanFromStripe } from "../subscriptionCheckout.service";
import {
  sendSubscriptionReceiptEmail,
  sendPaymentFailedEmail,
} from "../subscriptionEmail.service";
import { affiliateService } from "../../affiliate/affiliate.service";

// ═══════════════════════════════════════════════════════════════
// Compat helpers
// ═══════════════════════════════════════════════════════════════

function getInvoiceSubscriptionId(invoice: any): string | undefined {
  const fromParent = invoice?.parent?.subscription_details?.subscription;
  if (fromParent) {
    return typeof fromParent === "string" ? fromParent : fromParent?.id;
  }
  const fromTop = invoice?.subscription;
  if (fromTop) {
    return typeof fromTop === "string" ? fromTop : fromTop?.id;
  }
  return undefined;
}

async function resolveInvoicePaymentRef(
  s: Stripe,
  invoice: any
): Promise<string | undefined> {
  const inlinePI =
    typeof invoice?.payment_intent === "string"
      ? invoice.payment_intent
      : invoice?.payment_intent?.id;
  if (inlinePI) return inlinePI;

  const inlineCharge =
    typeof invoice?.charge === "string" ? invoice.charge : invoice?.charge?.id;
  if (inlineCharge) return inlineCharge;

  const inlinePayments = invoice?.payments?.data;
  if (Array.isArray(inlinePayments)) {
    for (const p of inlinePayments) {
      const pi =
        typeof p?.payment?.payment_intent === "string"
          ? p.payment.payment_intent
          : p?.payment?.payment_intent?.id;
      if (pi) return pi;
      const ch =
        typeof p?.payment?.charge === "string"
          ? p.payment.charge
          : p?.payment?.charge?.id;
      if (ch) return ch;
    }
  }

  try {
    const listResource = (s as any).invoicePayments;
    if (listResource?.list) {
      const list = await listResource.list({ invoice: invoice.id, limit: 10 });
      for (const p of list?.data || []) {
        const pi =
          typeof p?.payment?.payment_intent === "string"
            ? p.payment.payment_intent
            : p?.payment?.payment_intent?.id;
        if (pi) return pi;
        const ch =
          typeof p?.payment?.charge === "string"
            ? p.payment.charge
            : p?.payment?.charge?.id;
        if (ch) return ch;
      }
    }
  } catch (err: any) {
    console.warn(`[stripe] invoicePayments.list failed:`, err?.message);
  }

  try {
    const sub = (s.invoices as any)?.payments;
    if (sub?.list) {
      const list = await sub.list(invoice.id, { limit: 10 });
      for (const p of list?.data || []) {
        const pi =
          typeof p?.payment?.payment_intent === "string"
            ? p.payment.payment_intent
            : p?.payment?.payment_intent?.id;
        if (pi) return pi;
        const ch =
          typeof p?.payment?.charge === "string"
            ? p.payment.charge
            : p?.payment?.charge?.id;
        if (ch) return ch;
      }
    }
  } catch (err: any) {
    console.warn(`[stripe] invoices.payments.list failed:`, err?.message);
  }

  return undefined;
}

// ═══════════════════════════════════════════════════════════════
// Dispatcher
// ═══════════════════════════════════════════════════════════════

export async function handleStripeSubscriptionEvent(event: Stripe.Event): Promise<void> {
  switch (event.type) {
    case "invoice.paid":
      return handleInvoicePaid(event.data.object as Stripe.Invoice);
    case "invoice.payment_failed":
      return handleInvoiceFailed(event.data.object as Stripe.Invoice);
    case "customer.subscription.updated":
      return handleSubscriptionUpdated(event.data.object as Stripe.Subscription);
    case "customer.subscription.deleted":
      return handleSubscriptionDeleted(event.data.object as Stripe.Subscription);
    default:
      return;
  }
}

// ═══════════════════════════════════════════════════════════════
// invoice.paid — activation OR renewal OR proration + commission
// ═══════════════════════════════════════════════════════════════

async function handleInvoicePaid(invoice: Stripe.Invoice): Promise<void> {
  const stripeSubId = getInvoiceSubscriptionId(invoice);
  if (!stripeSubId) {
    console.log(
      `[stripe.subscription] invoice.paid skipped — no subscription on invoice ${invoice.id}`
    );
    return;
  }

  const subscription = await SubscriptionModel.findOne({
    stripeSubscriptionId: stripeSubId,
  });
  if (!subscription) {
    console.warn(
      `[stripe.subscription] sub not found for invoice.paid: ${stripeSubId}`
    );
    return;
  }

  const stripe = new Stripe(process.env.STRIPE_SECRET_KEY!);
  const stripeSub: any = await stripe.subscriptions.retrieve(String(stripeSubId));
  const item: any = stripeSub.items.data[0];
  const periodStart = new Date(item.current_period_start * 1000);
  const periodEnd = new Date(item.current_period_end * 1000);

  const billingReason: string = (invoice as any).billing_reason || "";
  const wasPending =
    subscription.status === "pending" || subscription.status === "trialing";

  await reconcileLocalPlanFromStripe(subscription, stripeSub);

  if (wasPending) {
    await SubscriptionLifecycle.activate(subscription);
  } else if (billingReason === "subscription_cycle") {
    await SubscriptionLifecycle.advancePeriod(subscription);
  }

  subscription.currentPeriodStart = periodStart;
  subscription.currentPeriodEnd = periodEnd;
  await subscription.save();

  const reason =
    wasPending
      ? "subscription_create"
      : billingReason === "subscription_update"
      ? "subscription_update"
      : "subscription_cycle";

  const paymentRef = await resolveInvoicePaymentRef(stripe, invoice);

  const localInvoice = await createInvoice({
    userId: String(subscription.user),
    subscriptionId: String(subscription._id),
    planId: String(subscription.plan),
    amount: (invoice.amount_paid || 0) / 100,
    currency: (invoice.currency || "usd").toUpperCase(),
    reason: reason as any,
    periodStart,
    periodEnd,
    provider: "stripe",
    providerInvoiceId: invoice.id,
    providerPaymentRef: paymentRef,
    status: "paid",
    paidAt: new Date(
      ((invoice as any).status_transitions?.paid_at || Date.now() / 1000) * 1000
    ),
    metadata: {
      stripeSubscriptionId: stripeSubId,
      billingReason,
      paymentRefSource: paymentRef ? "webhook" : "unresolved",
    },
  });

  console.log(
    `[stripe.subscription] invoice.paid → ${reason} for sub ${subscription._id}`,
    paymentRef
      ? `(payment: ${paymentRef.slice(0, 12)}…)`
      : "(⚠️ no payment ref)"
  );

  // ⭐ Fire-and-forget receipt email
  void sendSubscriptionReceiptEmail(subscription, localInvoice);

  // ⭐ Affiliate commission — only when a code was captured at subscribe
  if (
    (subscription as any).affiliateCode &&
    (reason === "subscription_create" || reason === "subscription_cycle")
  ) {
    try {
      const plan: any = await PlanModel.findById(subscription.plan).lean();
      if (plan) {
        await affiliateService.recordSubscriptionCommission({
          subscriptionId: subscription._id as any,
          subscriptionInvoiceId: (localInvoice as any)._id,
          affiliateCode: (subscription as any).affiliateCode,
          subscriberUserId: subscription.user as any,
          planId: subscription.plan as any,
          planCommissionPolicy: plan.commissionPolicy,
          amount: (invoice.amount_paid || 0) / 100,
          currency: (invoice.currency || "usd").toUpperCase(),
          invoiceReason: reason as any,
          periodStart,
          periodEnd,
        });
      }
    } catch (err: any) {
      console.error(
        `[webhook.stripe.commission] failed for sub ${subscription._id}:`,
        err?.message
      );
    }
  }
}

// ═══════════════════════════════════════════════════════════════
// invoice.payment_failed
// ═══════════════════════════════════════════════════════════════

async function handleInvoiceFailed(invoice: Stripe.Invoice): Promise<void> {
  const stripeSubId = getInvoiceSubscriptionId(invoice);
  if (!stripeSubId) return;

  const subscription = await SubscriptionModel.findOne({
    stripeSubscriptionId: stripeSubId,
  });
  if (!subscription) return;

  await markInvoiceFailed(
    invoice.id,
    (invoice as any).last_finalization_error?.message || "Payment failed"
  );

  const wasActive = subscription.status === "active";
  if (wasActive) {
    await SubscriptionLifecycle.markPastDue(subscription);
    void sendPaymentFailedEmail(subscription);
  }

  console.log(
    `[stripe.subscription] invoice.payment_failed → ${subscription.status} ${subscription._id}`
  );
}

// ═══════════════════════════════════════════════════════════════
// customer.subscription.updated / deleted
// ═══════════════════════════════════════════════════════════════

async function handleSubscriptionUpdated(
  stripeSub: Stripe.Subscription
): Promise<void> {
  const subscription = await SubscriptionModel.findOne({
    stripeSubscriptionId: stripeSub.id,
  });
  if (!subscription) return;

  await reconcileLocalPlanFromStripe(subscription, stripeSub);

  if (stripeSub.cancel_at_period_end && subscription.status !== "canceled") {
    await SubscriptionLifecycle.cancelAtPeriodEnd(subscription);
  } else if (
    !stripeSub.cancel_at_period_end &&
    subscription.status === "canceled"
  ) {
    await SubscriptionLifecycle.uncancel(subscription);
  }
}

async function handleSubscriptionDeleted(
  stripeSub: Stripe.Subscription
): Promise<void> {
  const subscription = await SubscriptionModel.findOne({
    stripeSubscriptionId: stripeSub.id,
  });
  if (!subscription) return;

  if (subscription.status !== "expired") {
    const reason: any =
      (stripeSub as any).cancellation_details?.reason === "payment_failed"
        ? "payment_failed"
        : "period_ended_no_renewal";
    await SubscriptionLifecycle.expire(subscription, reason);
    console.log(
      `[stripe.subscription] sub ${subscription._id} expired (${reason})`
    );
  }
}
// src/modules/subscription/webhooks/paypalSubscriptionWebhook.ts
import SubscriptionModel from "../subscription.model";
import { SubscriptionLifecycle } from "../subscription.lifecycle";
import { createInvoice } from "../subscriptionInvoice.service";

export async function handlePayPalSubscriptionEvent(body: any): Promise<void> {
  const eventType = body.event_type;
  const resource = body.resource || {};

  // ── Activation ──
  if (eventType === "BILLING.SUBSCRIPTION.ACTIVATED") {
    const paypalSubId = resource.id;
    const subscription = await SubscriptionModel.findOne({
      paypalSubscriptionId: paypalSubId,
    });
    if (!subscription) return;

    if (subscription.status === "pending" || subscription.status === "trialing") {
      await SubscriptionLifecycle.activate(subscription);

      // Record initial invoice
      const planSnapshot: any = (subscription as any).planSnapshot;
      await createInvoice({
        userId: String(subscription.user),
        subscriptionId: String(subscription._id),
        planId: String(subscription.plan),
        amount: planSnapshot?.price?.amount || 0,
        currency: planSnapshot?.price?.currency || "USD",
        reason: "subscription_create",
        periodStart: (subscription as any).currentPeriodStart,
        periodEnd: (subscription as any).currentPeriodEnd,
        provider: "paypal",
        providerInvoiceId: `paypal-${paypalSubId}-initial-${Date.now()}`,
        status: "paid",
        paidAt: new Date(),
      });

      console.log(`[paypal.subscription] activated ${subscription._id}`);
    }
    return;
  }

  // ── Cancelled / expired ──
  if (
    eventType === "BILLING.SUBSCRIPTION.CANCELLED" ||
    eventType === "BILLING.SUBSCRIPTION.EXPIRED" ||
    eventType === "BILLING.SUBSCRIPTION.SUSPENDED"
  ) {
    const paypalSubId = resource.id;
    const subscription = await SubscriptionModel.findOne({
      paypalSubscriptionId: paypalSubId,
    });
    if (!subscription) return;
    if (subscription.status === "expired") return;

    const reason = eventType === "BILLING.SUBSCRIPTION.EXPIRED"
      ? "period_ended_no_renewal"
      : "canceled_by_user";

    await SubscriptionLifecycle.expire(subscription, reason);
    console.log(`[paypal.subscription] ${paypalSubId} → expired (${reason})`);
    return;
  }

  // ── Payment completed (renewal) ──
  if (eventType === "PAYMENT.SALE.COMPLETED") {
    const paypalSubId = resource.billing_agreement_id;
    if (!paypalSubId) return;

    const subscription = await SubscriptionModel.findOne({
      paypalSubscriptionId: paypalSubId,
    });
    if (!subscription) return;

    // Advance period on renewal
    if (subscription.status === "active" || subscription.status === "past_due") {
      await SubscriptionLifecycle.advancePeriod(subscription);
    }

    const amount = parseFloat(resource.amount?.total || "0");
    const currency = resource.amount?.currency || "USD";

    await createInvoice({
      userId: String(subscription.user),
      subscriptionId: String(subscription._id),
      planId: String(subscription.plan),
      amount,
      currency,
      reason: "subscription_cycle",
      periodStart: (subscription as any).currentPeriodStart || new Date(),
      periodEnd: (subscription as any).currentPeriodEnd || new Date(),
      provider: "paypal",
      providerInvoiceId: resource.id,
      providerPaymentRef: resource.id,
      status: "paid",
      paidAt: new Date(resource.create_time || Date.now()),
    });

    console.log(`[paypal.subscription] renewal payment for ${subscription._id}`);
    return;
  }

  // ── Payment failed ──
  if (eventType === "BILLING.SUBSCRIPTION.PAYMENT.FAILED") {
    const paypalSubId = resource.id;
    const subscription = await SubscriptionModel.findOne({
      paypalSubscriptionId: paypalSubId,
    });
    if (!subscription) return;

    if (subscription.status === "active") {
      await SubscriptionLifecycle.markPastDue(subscription);
      console.log(`[paypal.subscription] ${paypalSubId} → past_due`);
    }
  }
}
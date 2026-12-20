// src/modules/payments/webhook.controller.ts
import { Request, Response, NextFunction } from "express";
import { paymentProviders } from "./factory";
import { paymentService } from "./payment.service";
import { orderService } from "../order/order.service";
import { handleStripeSubscriptionEvent } from "../subscription/webhooks/stripeSubscriptionWebhook";
import { handlePayPalSubscriptionEvent } from "../subscription/webhooks/paypalSubscriptionWebhook";

async function handleEvent(name: "stripe" | "paypal", headers: any, rawBody: Buffer | string) {
  const adapter = paymentProviders.get(name);
  const event = await adapter.verifyWebhook(headers, rawBody);

  // ── Subscription webhooks (raw Stripe event) ──
  if (name === "stripe" && event.raw?.type && (
    event.raw.type.startsWith("invoice.") ||
    event.raw.type.startsWith("customer.subscription.")
  )) {
    try {
      await handleStripeSubscriptionEvent(event.raw);
    } catch (err: any) {
      console.error(`[webhook.stripe.subscription] failed:`, err?.message);
    }
  }

  // ── Subscription webhooks (raw PayPal event) ──
  if (name === "paypal" && event.raw?.event_type && (
    event.raw.event_type.startsWith("BILLING.SUBSCRIPTION.") ||
    event.raw.event_type === "PAYMENT.SALE.COMPLETED"
  )) {
    try {
      await handlePayPalSubscriptionEvent(event.raw);
    } catch (err: any) {
      console.error(`[webhook.paypal.subscription] failed:`, err?.message);
    }
  }

  switch (event.eventType) {
    case "payment.succeeded": {
      // ⭐ NEW — Addon PaymentIntent?
      const rawPI = event.raw?.data?.object;
      if (
        name === "stripe" &&
        rawPI?.metadata?.type === "addon" &&
        rawPI?.metadata?.addonId &&
        rawPI?.metadata?.userId
      ) {
        try {
          const { finalizeAddonPurchase } = await import("../addon/addonCheckout.service");
          await finalizeAddonPurchase(rawPI.id, rawPI);
          console.log(`[webhook.stripe.addon] finalized PI ${rawPI.id}`);
        } catch (err: any) {
          console.error(`[webhook.stripe.addon] failed:`, err?.message);
        }
        break;
      }

      // Existing order payment flow
      if (event.orderId && !event.subscriptionId) {
        await paymentService.markSucceeded(event.paymentRef!, event.raw);
        await orderService.markPaid(event.orderId, {
          free: false,
          subscriptionId: event.subscriptionId,
        });
      } else if (event.paymentRef) {
        await paymentService.markSucceeded(event.paymentRef, event.raw);
      }
      break;
    }
    case "payment.failed": {
      if (event.paymentRef) await paymentService.markFailed(event.paymentRef, event.raw);
      if (event.orderId) await orderService.markFailed(event.orderId);
      break;
    }
    case "subscription.renewed":
    case "subscription.cancelled":
    case "refund.created":
    case "ignored":
      break;
  }
  return event;
}

export const webhookController = {
  async stripe(req: Request, res: Response, next: NextFunction) {
    try {
      await handleEvent("stripe", req.headers as any, req.body as Buffer);
      res.json({ received: true });
    } catch (err) { next(err); }
  },
  async paypal(req: Request, res: Response, next: NextFunction) {
    try {
      await handleEvent("paypal", req.headers as any, req.body as Buffer);
      res.json({ received: true });
    } catch (err) { next(err); }
  },
};
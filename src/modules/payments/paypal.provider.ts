// src/modules/payments/paypal.provider.ts
import axios from "axios";
import { PaymentProvider, PaymentAdapterInput, PaymentResult, ParsedPaymentEvent } from "./provider.interface";
import { AppError } from "../../utils/appError";

const PAYPAL_API = process.env.PAYPAL_ENV === "live"
  ? "https://api-m.paypal.com"
  : "https://api-m.sandbox.paypal.com";

async function getAccessToken(): Promise<string> {
  const clientId = process.env.PAYPAL_CLIENT_ID;
  const secret = process.env.PAYPAL_CLIENT_SECRET;
  if (!clientId || !secret) throw new AppError("PayPal credentials not configured", 500);

  const auth = Buffer.from(`${clientId}:${secret}`).toString("base64");
  const { data } = await axios.post(
    `${PAYPAL_API}/v1/oauth2/token`,
    "grant_type=client_credentials",
    {
      headers: {
        Authorization: `Basic ${auth}`,
        "Content-Type": "application/x-www-form-urlencoded",
      },
    }
  );
  return data.access_token;
}

// ═══════════════════════════════════════════════════════════════
// ⭐ PayPal billing plan helper — used by paypalCheckout.service.ts
// Caches the PayPal Plan ID on the Plan document so we don't recreate
// it on every checkout. Invalidated automatically when the plan's
// price changes (see plan.model.ts pre-save hook).
// ═══════════════════════════════════════════════════════════════

export async function ensurePayPalPlan(plan: any): Promise<string> {
  // Cache hit
  if (plan.paypalPlanId) return plan.paypalPlanId;

  if (plan.price.billingCycle === "lifetime") {
    throw new AppError(
      "Lifetime plans cannot be subscribed via PayPal recurring billing. Use one-time checkout.",
      400
    );
  }

  const token = await getAccessToken();

  // 1. Create the PayPal Product
  const productRes = await axios.post(
    `${PAYPAL_API}/v1/catalogs/products`,
    {
      name: plan.name,
      description: plan.description || undefined,
      type: "SERVICE",
      category: "SOFTWARE",
    },
    {
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        "PayPal-Request-Id": `plan-prod-${String(plan._id)}-${Date.now()}`,
      },
    }
  );
  const productId = productRes.data.id;

  // 2. Create the PayPal Billing Plan
  const intervalUnit = plan.price.billingCycle === "monthly" ? "MONTH" : "YEAR";

  const planRes = await axios.post(
    `${PAYPAL_API}/v1/billing/plans`,
    {
      product_id: productId,
      name: plan.name,
      description: plan.description || undefined,
      billing_cycles: [
        {
          frequency: { interval_unit: intervalUnit, interval_count: 1 },
          tenure_type: "REGULAR",
          sequence: 1,
          total_cycles: 0, // infinite
          pricing_scheme: {
            fixed_price: {
              value: plan.price.amount.toFixed(2),
              currency_code: plan.price.currency,
            },
          },
        },
      ],
      payment_preferences: {
        auto_bill_outstanding: true,
        setup_fee_failure_action: "CONTINUE",
        payment_failure_threshold: 3,
      },
    },
    {
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        "PayPal-Request-Id": `plan-${String(plan._id)}-${Date.now()}`,
      },
    }
  );

  // Cache on plan doc
  plan.paypalPlanId = planRes.data.id;
  plan.externalPriceSyncedAt = new Date();
  await plan.save();

  return planRes.data.id;
}

// ═══════════════════════════════════════════════════════════════
// Provider implementation
// ═══════════════════════════════════════════════════════════════

export class PayPalProvider implements PaymentProvider {
  name = "paypal" as const;

  async createOneTimePayment(input: PaymentAdapterInput): Promise<PaymentResult> {
    const token = await getAccessToken();
    const { data } = await axios.post(
      `${PAYPAL_API}/v2/checkout/orders`,
      {
        intent: "CAPTURE",
        purchase_units: [{
          reference_id: String(input.order._id),
          amount: {
            currency_code: input.order.currency,
            value: input.order.total.toFixed(2),
          },
          description: `Order ${input.order.orderNumber}`,
        }],
        application_context: {
          brand_name: "Paslearn",
          return_url: input.successUrl,
          cancel_url: input.cancelUrl,
        },
      },
      { headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" } }
    );

    const approval = data.links.find((l: any) => l.rel === "approve")?.href;
    return { providerRef: data.id, approvalUrl: approval };
  }

  async createSubscription(_input: PaymentAdapterInput): Promise<PaymentResult> {
    // PayPal subscription creation is handled by subscriptionCheckout.service.ts
    // and paypalCheckout.service.ts, which pre-create the PayPal Plan and then
    // call /v1/billing/subscriptions directly.
    throw new AppError(
      "Use /api/subscriptions/checkout with provider=paypal for subscription creation",
      400
    );
  }

  async refund(paymentRef: string, amount: number) {
    // paymentRef here is the capture ID; must be provided by caller
    const token = await getAccessToken();
    const { data } = await axios.post(
      `${PAYPAL_API}/v2/payments/captures/${paymentRef}/refund`,
      { amount: { value: amount.toFixed(2), currency_code: "USD" } },
      { headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" } }
    );
    return { refundRef: data.id, status: data.status };
  }

  async verifyWebhook(headers: Record<string, any>, rawBody: Buffer | string): Promise<ParsedPaymentEvent> {
    const token = await getAccessToken();
    const body = typeof rawBody === "string" ? JSON.parse(rawBody) : JSON.parse(rawBody.toString());

    // Verify signature with PayPal
    const verifyRes = await axios.post(
      `${PAYPAL_API}/v1/notifications/verify-webhook-signature`,
      {
        auth_algo: headers["paypal-auth-algo"],
        cert_url: headers["paypal-cert-url"],
        transmission_id: headers["paypal-transmission-id"],
        transmission_sig: headers["paypal-transmission-sig"],
        transmission_time: headers["paypal-transmission-time"],
        webhook_id: process.env.PAYPAL_WEBHOOK_ID,
        webhook_event: body,
      },
      { headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" } }
    );

    if (verifyRes.data.verification_status !== "SUCCESS") {
      throw new AppError("PayPal webhook signature verification failed", 400);
    }

    // ── Subscription events ──
    // These fall through to `ignored` here, but webhook.controller.ts
    // reads `event.raw.event_type` and routes them to handlePayPalSubscriptionEvent.
    if (body.event_type === "BILLING.SUBSCRIPTION.ACTIVATED") {
      return {
        eventType: "subscription.renewed",
        subscriptionId: body.resource?.id,
        raw: body,
      };
    }

    if (
      body.event_type === "BILLING.SUBSCRIPTION.CANCELLED" ||
      body.event_type === "BILLING.SUBSCRIPTION.EXPIRED" ||
      body.event_type === "BILLING.SUBSCRIPTION.SUSPENDED"
    ) {
      return {
        eventType: "subscription.cancelled",
        subscriptionId: body.resource?.id,
        raw: body,
      };
    }

    if (body.event_type === "BILLING.SUBSCRIPTION.PAYMENT.FAILED") {
      return {
        eventType: "payment.failed",
        subscriptionId: body.resource?.id,
        raw: body,
      };
    }

    if (body.event_type === "PAYMENT.SALE.COMPLETED") {
      return {
        eventType: "payment.succeeded",
        orderId: body.resource?.custom || body.resource?.invoice_id,
        paymentRef: body.resource?.id,
        subscriptionId: body.resource?.billing_agreement_id,
        amount: parseFloat(body.resource?.amount?.total || "0"),
        currency: body.resource?.amount?.currency || "USD",
        raw: body,
      };
    }

    // ── One-time payment events ──
    if (body.event_type === "CHECKOUT.ORDER.APPROVED") {
      const orderId = body.resource.id;
      const captureRes = await axios.post(
        `${PAYPAL_API}/v2/checkout/orders/${orderId}/capture`,
        {},
        { headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" } }
      );
      const pu = captureRes.data.purchase_units?.[0];
      const captureId = pu?.payments?.captures?.[0]?.id;
      return {
        eventType: "payment.succeeded",
        orderId: pu?.reference_id,
        paymentRef: captureId,
        amount: parseFloat(pu?.payments?.captures?.[0]?.amount?.value || "0"),
        currency: pu?.payments?.captures?.[0]?.amount?.currency_code || "USD",
        raw: captureRes.data,
      };
    }

    if (body.event_type === "PAYMENT.CAPTURE.COMPLETED") {
      return {
        eventType: "payment.succeeded",
        orderId: body.resource.purchase_units?.[0]?.reference_id,
        paymentRef: body.resource.id,
        amount: parseFloat(body.resource.amount?.value || "0"),
        currency: body.resource.amount?.currency_code || "USD",
        raw: body,
      };
    }

    if (body.event_type === "PAYMENT.CAPTURE.DENIED") {
      return {
        eventType: "payment.failed",
        orderId: body.resource.purchase_units?.[0]?.reference_id,
        paymentRef: body.resource.id,
        raw: body,
      };
    }

    return { eventType: "ignored", raw: body };
  }

  async retrievePaymentStatus(
    providerRef: string
  ): Promise<"succeeded" | "pending" | "failed" | "unknown"> {
    try {
      const token = await getAccessToken();
      const { data } = await axios.get(
        `${PAYPAL_API}/v2/checkout/orders/${providerRef}`,
        { headers: { Authorization: `Bearer ${token}` } }
      );
      if (data.status === "COMPLETED") return "succeeded";
      if (
        data.status === "APPROVED" ||
        data.status === "CREATED" ||
        data.status === "PAYER_ACTION_REQUIRED"
      ) return "pending";
      if (data.status === "VOIDED") return "failed";
      return "unknown";
    } catch {
      return "unknown";
    }
  }
}
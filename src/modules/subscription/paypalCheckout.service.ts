// src/modules/subscription/paypalCheckout.service.ts
import axios from "axios";
import SubscriptionModel from "./subscription.model";
import PlanModel from "../plan/plan.model";
import UserModel from "../../models/user.model";
import { ensurePayPalPlan } from "../payments/paypal.provider";
import { buildPlanSnapshot } from "../plan/plan.service";
import { invalidateUserCache } from "../featureAccess/featureCache";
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

export async function createPayPalCheckout(params: {
  userId: string;
  planId: string;
  returnUrl: string;
  cancelUrl: string;
}): Promise<{
  approvalUrl: string;
  subscriptionId: string;
  localSubscriptionId: string;
}> {
  const plan: any = await PlanModel.findById(params.planId);
  if (!plan) throw new AppError("Plan not found", 404);
  if (!plan.isActive) throw new AppError("Plan is not available", 400);
  if (plan.price.amount <= 0) {
    throw new AppError("Free plans do not require checkout", 400);
  }
  if (plan.price.billingCycle === "lifetime") {
    throw new AppError("Lifetime plans cannot be subscribed via PayPal recurring billing", 400);
  }

  const existing = await SubscriptionModel.findOne({
    user: params.userId,
    status: { $in: ["pending", "trialing", "active", "past_due"] },
  });
  if (existing) {
    throw new AppError(
      "You already have an active subscription. Change your plan from subscription settings.",
      400
    );
  }

  const user: any = await UserModel.findById(params.userId).lean();
  if (!user) throw new AppError("User not found", 404);

  // Ensure PayPal plan exists (cached on plan document)
  const paypalPlanId = await ensurePayPalPlan(plan);

  const token = await getAccessToken();

  // Create local sub first (pending)
  const snapshot = buildPlanSnapshot(plan);
  const localSub = await SubscriptionModel.create({
    user: params.userId,
    plan: plan._id,
    status: "pending",
    billingCycle: plan.price.billingCycle,
    startDate: new Date(),
    autoRenew: true,
    planSnapshot: snapshot,
    currentPeriodStart: new Date(),
  });

  // Create PayPal subscription
  const res = await axios.post(
    `${PAYPAL_API}/v1/billing/subscriptions`,
    {
      plan_id: paypalPlanId,
      subscriber: {
        email_address: user.email,
        name: { given_name: user.name?.split(" ")[0] || user.name || "Customer" },
      },
      application_context: {
        brand_name: "Paslearn",
        locale: "en-US",
        shipping_preference: "NO_SHIPPING",
        user_action: "SUBSCRIBE_NOW",
        return_url: params.returnUrl,
        cancel_url: params.cancelUrl,
      },
      custom_id: String(localSub._id),
    },
    {
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        "PayPal-Request-Id": `sub-${String(localSub._id)}`,
      },
    }
  );

  const approvalUrl = res.data.links?.find((l: any) => l.rel === "approve")?.href;
  if (!approvalUrl) throw new AppError("PayPal did not return an approval URL", 500);

  (localSub as any).paypalSubscriptionId = res.data.id;
  await localSub.save();

  invalidateUserCache(params.userId);

  return {
    approvalUrl,
    subscriptionId: res.data.id,
    localSubscriptionId: String(localSub._id),
  };
}
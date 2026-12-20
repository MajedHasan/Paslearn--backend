// src/modules/subscription/subscription.interface.ts
import { Document, Types } from "mongoose";

export type SubscriptionStatus =
  | "pending"
  | "trialing"
  | "active"
  | "past_due"
  | "canceled"
  | "expired";

export type ExpireReason =
  | "trial_ended"
  | "payment_failed"
  | "canceled_by_user"
  | "canceled_by_admin"
  | "refunded"
  | "admin_expired"
  | "period_ended_no_renewal";

export interface ISubscriptionPlanSnapshot {
  planId: string;
  name: string;
  slug: string;
  price: { amount: number; currency: string; billingCycle: string };
  featureValues: Record<string, boolean | number | string>;
  applicableTo: string[];
  snapshotAt: Date;
}

export interface ISubscription extends Document {
  user: Types.ObjectId;
  plan: Types.ObjectId;

  status: SubscriptionStatus;
  billingCycle: "monthly" | "yearly" | "lifetime";

  startDate: Date;
  endDate?: Date;

  trialEndsAt?: Date;
  currentPeriodStart: Date;
  currentPeriodEnd?: Date;
  canceledAt?: Date;
  cancelAtPeriodEnd: boolean;
  expiredAt?: Date;
  expireReason?: ExpireReason;

  autoRenew: boolean;
  dunningAttempts: number;
  lastPaymentAttemptAt?: Date;
  nextDunningAt?: Date;
  gracePeriodOverrideUntil?: Date;

  planSnapshot?: ISubscriptionPlanSnapshot;

  // ⭐ Affiliate attribution — frozen at first successful subscribe.
  //    Used by the webhook to record commissions on every qualifying invoice.
  affiliateCode?: string;
  affiliateUserId?: Types.ObjectId;

  stripeSubscriptionId?: string;
  paypalSubscriptionId?: string;

  metadata?: Record<string, any>;

  createdAt: Date;
  updatedAt: Date;
}
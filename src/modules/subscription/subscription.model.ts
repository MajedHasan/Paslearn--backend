// src/modules/subscription/subscription.model.ts
import mongoose, { Schema } from "mongoose";
import { ISubscription } from "./subscription.interface";

const PlanSnapshotSchema = new Schema(
  {
    planId: { type: String, required: true },
    name: { type: String, required: true },
    slug: { type: String, required: true },
    price: {
      amount: { type: Number, required: true },
      currency: { type: String, required: true },
      billingCycle: { type: String, required: true },
    },
    featureValues: { type: Schema.Types.Mixed, default: {} },
    applicableTo: { type: [String], default: [] },
    snapshotAt: { type: Date, required: true },
  },
  { _id: false }
);

const SubscriptionSchema = new Schema<ISubscription>(
  {
    user: { type: Schema.Types.ObjectId, ref: "User", required: true, index: true },
    plan: { type: Schema.Types.ObjectId, ref: "Plan", required: true, index: true },

    status: {
      type: String,
      enum: ["pending", "trialing", "active", "past_due", "canceled", "expired"],
      default: "pending",
      index: true,
    },
    billingCycle: {
      type: String,
      enum: ["monthly", "yearly", "lifetime"],
      required: true,
    },

    startDate: { type: Date, required: true },
    endDate: { type: Date },

    trialEndsAt: { type: Date, index: true },
    currentPeriodStart: { type: Date, required: true },
    currentPeriodEnd: { type: Date, index: true },
    canceledAt: { type: Date },
    cancelAtPeriodEnd: { type: Boolean, default: false, index: true },
    expiredAt: { type: Date },
    expireReason: {
      type: String,
      enum: [
        "trial_ended",
        "payment_failed",
        "canceled_by_user",
        "canceled_by_admin",
        "refunded",
        "admin_expired",
        "period_ended_no_renewal",
      ],
    },

    autoRenew: { type: Boolean, default: false },
    dunningAttempts: { type: Number, default: 0, min: 0 },
    lastPaymentAttemptAt: { type: Date },
    nextDunningAt: { type: Date, index: true },
    gracePeriodOverrideUntil: { type: Date, index: true },

    planSnapshot: { type: PlanSnapshotSchema, default: null },

    // ⭐ Affiliate attribution — frozen at subscribe time
    affiliateCode: { type: String, index: true, sparse: true },
    affiliateUserId: { type: Schema.Types.ObjectId, ref: "User" },

    stripeSubscriptionId: { type: String, index: true, sparse: true },
    paypalSubscriptionId: { type: String, index: true, sparse: true },

    metadata: { type: Schema.Types.Mixed, default: {} },
  },
  { timestamps: true, versionKey: false }
);

SubscriptionSchema.index({ status: 1, trialEndsAt: 1 });
SubscriptionSchema.index({ status: 1, currentPeriodEnd: 1 });
SubscriptionSchema.index({ status: 1, nextDunningAt: 1 });
SubscriptionSchema.index({ user: 1, status: 1 });

SubscriptionSchema.index(
  { user: 1 },
  {
    unique: true,
    partialFilterExpression: {
      status: { $in: ["pending", "trialing", "active", "past_due", "canceled"] },
    },
  }
);

export default mongoose.model<ISubscription>("Subscription", SubscriptionSchema);
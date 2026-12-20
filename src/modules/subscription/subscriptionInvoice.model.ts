// src/modules/subscription/subscriptionInvoice.model.ts
import mongoose, { Schema } from "mongoose";
import { ISubscriptionInvoice } from "./subscriptionInvoice.interface";

const SubscriptionInvoiceSchema = new Schema<ISubscriptionInvoice>(
  {
    user: { type: Schema.Types.ObjectId, ref: "User", required: true, index: true },
    subscription: { type: Schema.Types.ObjectId, ref: "Subscription", required: true, index: true },
    planId: { type: String, required: true },

    invoiceNumber: { type: String, required: true, unique: true, index: true },

    amount: { type: Number, required: true, min: 0 },
    amountPaid: { type: Number, default: 0, min: 0 },
    currency: { type: String, required: true, uppercase: true },

    status: {
      type: String,
      enum: ["draft", "open", "paid", "failed", "void", "refunded"],
      default: "open",
      index: true,
    },
    reason: {
      type: String,
      enum: ["subscription_create", "subscription_cycle", "subscription_update", "manual"],
      required: true,
    },

    periodStart: { type: Date, required: true },
    periodEnd: { type: Date, required: true },

    provider: { type: String, enum: ["stripe", "paypal", "manual"], required: true },
    providerInvoiceId: { type: String, index: true, sparse: true },
    providerPaymentRef: String,

    paidAt: Date,
    failedAt: Date,
    failureReason: String,

    // ⭐ Refund tracking (NEW)
    refundedAt: Date,
    refundedAmount: { type: Number, default: 0 },
    refundedBy: { type: Schema.Types.ObjectId, ref: "User" },
    refundReason: String,
    refundProviderRef: String,

    metadata: { type: Schema.Types.Mixed, default: {} },
  },
  { timestamps: true, versionKey: false }
);

SubscriptionInvoiceSchema.index({ user: 1, createdAt: -1 });
SubscriptionInvoiceSchema.index({ subscription: 1, createdAt: -1 });

export default mongoose.model<ISubscriptionInvoice>(
  "SubscriptionInvoice",
  SubscriptionInvoiceSchema
);
// src/modules/addon/addon.model.ts
import mongoose, { Schema } from "mongoose";
import { IAddon, IAddonPurchase } from "./addon.interface";

const AddonPriceSchema = new Schema(
  {
    amount: { type: Number, required: true, min: 0 },
    currency: { type: String, required: true, default: "USD", uppercase: true, trim: true },
    billingCycle: { type: String, enum: ["monthly", "yearly", "lifetime", "one_time"], required: true },
  },
  { _id: false }
);

const AddonSchema = new Schema<IAddon>(
  {
    name: { type: String, required: true, trim: true },
    slug: { type: String, required: true, unique: true, lowercase: true, trim: true, index: true },
    description: { type: String, default: "" },
    icon: { type: String, trim: true },
    badge: { type: String, trim: true },

    price: { type: AddonPriceSchema, required: true },

    isActive: { type: Boolean, default: true, index: true },
    isFeatured: { type: Boolean, default: false },
    sortOrder: { type: Number, default: 0, index: true },

    featureValues: { type: Schema.Types.Mixed, default: {} },

    minPlanTier: { type: String },
    applicableTo: { type: [String], enum: ["teacher", "student", "affiliate", "all"], default: ["teacher"] },
    maxPurchases: { type: Number, default: 0, min: 0 },
  },
  { timestamps: true, versionKey: false }
);

AddonSchema.index({ isActive: 1, sortOrder: 1 });

export const AddonModel = mongoose.model<IAddon>("Addon", AddonSchema);

const AddonSnapshotSchema = new Schema(
  {
    addonId: { type: String, required: true },
    name: { type: String, required: true },
    slug: { type: String, required: true },
    featureValues: { type: Schema.Types.Mixed, default: {} },
    price: AddonPriceSchema,
    snapshotAt: { type: Date, required: true, default: Date.now },
  },
  { _id: false }
);

const AddonPurchaseSchema = new Schema<IAddonPurchase>(
  {
    user: { type: Schema.Types.ObjectId, ref: "User", required: true, index: true },
    addon: { type: Schema.Types.ObjectId, ref: "Addon", required: true, index: true },
    order: { type: Schema.Types.ObjectId, ref: "Order" },
    purchaseNumber: { type: Number, required: true, default: 1 },

    status: { type: String, enum: ["active", "expired", "canceled", "refunded"], default: "active", index: true },

    addonSnapshot: { type: AddonSnapshotSchema, required: true },

    startDate: { type: Date, required: true, default: Date.now },
    endDate: { type: Date },
    autoRenew: { type: Boolean, default: false },
    pricePaid: { type: Number, required: true },
    currency: { type: String, required: true, default: "USD" },
    providerSubscriptionId: String,
    providerPaymentRef: { type: String, index: true, sparse: true },

    // ⭐ Expiry tracking
    expiredAt: { type: Date, index: true },
    expiredReason: String,

    // ⭐ Refund tracking
    refundedAt: Date,
    refundProviderRef: String,
    refundReason: String,
  },
  { timestamps: true, versionKey: false }
);

AddonPurchaseSchema.index({ user: 1, status: 1 });
AddonPurchaseSchema.index({ user: 1, addon: 1 });

export const AddonPurchaseModel = mongoose.model<IAddonPurchase>("AddonPurchase", AddonPurchaseSchema);
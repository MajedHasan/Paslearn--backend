// src/modules/addon/addon.interface.ts
import { Document, Types } from "mongoose";

export type AddonBillingCycle = "monthly" | "yearly" | "lifetime" | "one_time";
export type AddonAudience = "teacher" | "student" | "affiliate" | "all";
export type AddonPurchaseStatus = "active" | "expired" | "canceled" | "refunded";

export interface IAddonPrice {
  amount: number;
  currency: string;
  billingCycle: AddonBillingCycle;
}

export interface IAddon extends Document {
  name: string;
  slug: string;
  description: string;
  icon?: string;
  badge?: string;
  price: IAddonPrice;

  isActive: boolean;
  isFeatured: boolean;
  sortOrder: number;

  featureValues: Record<string, boolean | number | string>;

  minPlanTier?: string;
  applicableTo: AddonAudience[];
  maxPurchases: number;   // 0 = unlimited per user

  createdAt: Date;
  updatedAt: Date;
}

export interface IAddonPurchase extends Document {
  user: Types.ObjectId;
  addon: Types.ObjectId;
  order?: Types.ObjectId;
  purchaseNumber: number;
  status: AddonPurchaseStatus;

  // ⭐ Frozen at purchase time
  addonSnapshot: {
    addonId: string;
    name: string;
    slug: string;
    featureValues: Record<string, boolean | number | string>;
    price: IAddonPrice;
    snapshotAt: Date;
  };

  startDate: Date;
  endDate?: Date;
  autoRenew: boolean;
  pricePaid: number;
  currency: string;
  providerSubscriptionId?: string;
  providerPaymentRef?: string;

  // ⭐ Expiry tracking
  expiredAt?: Date;
  expiredReason?: string;

  // ⭐ Refund tracking
  refundedAt?: Date;
  refundProviderRef?: string;
  refundReason?: string;

  createdAt: Date;
  updatedAt: Date;
}
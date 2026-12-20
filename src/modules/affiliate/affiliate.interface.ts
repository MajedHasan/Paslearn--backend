// src/modules/affiliate/affiliate.interface.ts
import { Document, Types } from "mongoose";

export interface IAffiliateProfile extends Document {
  user: Types.ObjectId;
  referralCode: string;
  status: "active" | "suspended";
  payoutMethod?: "stripe" | "paypal" | "manual";
  payoutDetails?: Record<string, any>;
  totalEarned: number;
  totalPending: number;       // in escrow
  totalAvailable: number;     // withdrawable now
  totalPaid: number;
  createdAt: Date;
  updatedAt: Date;
}

export type CommissionSourceType = "order" | "subscription";

export interface ICommission extends Document {
  affiliate: Types.ObjectId;
  affiliateCode: string;

  // ⭐ Source — one of these is set (order-based OR subscription-based)
  sourceType: CommissionSourceType;

  // Order-based fields (optional now)
  product?: Types.ObjectId;
  order?: Types.ObjectId;
  orderItem?: Types.ObjectId;

  // Subscription-based fields (optional)
  subscription?: Types.ObjectId;
  subscriptionInvoice?: Types.ObjectId;
  plan?: Types.ObjectId;

  // ⭐ null for platform subscriptions (commission paid by the platform)
  teacher?: Types.ObjectId;

  type: "one_time" | "recurring";
  valueType: "percent" | "flat";
  value: number;
  amount: number;
  currency: string;
  holdUntil?: Date;
  periodStart?: Date;
  periodEnd?: Date | null;
  occurrenceNumber?: number;
  isFinal?: boolean;
  status: "pending" | "approved" | "paid" | "reversed";
  paidAt?: Date;
  createdAt: Date;
}

export interface IPayoutMethodDetails {
  paypalEmail?: string;
  accountHolderName?: string;
  bankName?: string;
  accountNumber?: string;
  country?: string;
  swiftCode?: string;
  additionalNote?: string;
}

export interface IPayout extends Document {
  affiliate: Types.ObjectId;
  method: "stripe" | "paypal" | "manual";
  amount: number;
  status: "requested" | "approved" | "paid" | "rejected";
  reason?: string;
  externalRef?: string;
  methodDetails?: IPayoutMethodDetails;
  processedAt?: Date | null;
  createdAt: Date;
  updatedAt: Date;
}
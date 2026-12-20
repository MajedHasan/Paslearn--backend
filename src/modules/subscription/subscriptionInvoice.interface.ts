// src/modules/subscription/subscriptionInvoice.interface.ts
import { Document, Types } from "mongoose";

export type InvoiceStatus = "draft" | "open" | "paid" | "failed" | "void" | "refunded";
export type InvoiceReason =
  | "subscription_create"
  | "subscription_cycle"
  | "subscription_update"
  | "manual";

export interface ISubscriptionInvoice extends Document {
  user: Types.ObjectId;
  subscription: Types.ObjectId;
  planId: string;

  invoiceNumber: string;

  amount: number;
  amountPaid: number;
  currency: string;

  status: InvoiceStatus;
  reason: InvoiceReason;

  periodStart: Date;
  periodEnd: Date;

  provider: "stripe" | "paypal" | "manual";
  providerInvoiceId?: string;
  providerPaymentRef?: string;

  paidAt?: Date;
  failedAt?: Date;
  failureReason?: string;

  // ⭐ Refund tracking (NEW)
  refundedAt?: Date;
  refundedAmount?: number;
  refundedBy?: Types.ObjectId;
  refundReason?: string;
  refundProviderRef?: string;

  metadata?: Record<string, any>;
  createdAt: Date;
  updatedAt: Date;
}
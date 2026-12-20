// src/modules/subscription/subscriptionInvoice.service.ts
import SubscriptionInvoiceModel from "./subscriptionInvoice.model";
import { ISubscriptionInvoice, InvoiceReason } from "./subscriptionInvoice.interface";
import { Types } from "mongoose";

let invoiceCounter = 0;

function generateInvoiceNumber(): string {
  const now = new Date();
  const y = now.getUTCFullYear();
  const m = String(now.getUTCMonth() + 1).padStart(2, "0");
  const rand = Math.random().toString(36).slice(2, 8).toUpperCase();
  invoiceCounter += 1;
  return `SUB-${y}${m}-${rand}`;
}

export async function createInvoice(params: {
  userId: string;
  subscriptionId: string;
  planId: string;
  amount: number;
  currency: string;
  reason: InvoiceReason;
  periodStart: Date;
  periodEnd: Date;
  provider: "stripe" | "paypal" | "manual";
  providerInvoiceId?: string;
  providerPaymentRef?: string;
  status?: "open" | "paid";
  paidAt?: Date;
  metadata?: Record<string, any>;
}): Promise<ISubscriptionInvoice> {
  // ⭐ Idempotency — if providerInvoiceId provided and already exists, return existing
  if (params.providerInvoiceId) {
    const existing = await SubscriptionInvoiceModel.findOne({
      providerInvoiceId: params.providerInvoiceId,
    });
    if (existing) return existing;
  }

  return SubscriptionInvoiceModel.create({
    user: new Types.ObjectId(params.userId),
    subscription: new Types.ObjectId(params.subscriptionId),
    planId: params.planId,
    invoiceNumber: generateInvoiceNumber(),
    amount: params.amount,
    amountPaid: params.status === "paid" ? params.amount : 0,
    currency: params.currency,
    status: params.status || "open",
    reason: params.reason,
    periodStart: params.periodStart,
    periodEnd: params.periodEnd,
    provider: params.provider,
    providerInvoiceId: params.providerInvoiceId,
    providerPaymentRef: params.providerPaymentRef,
    paidAt: params.paidAt,
    metadata: params.metadata || {},
  });
}

export async function markInvoicePaid(
  providerInvoiceId: string,
  paidAt: Date,
  amountPaid?: number,
  providerPaymentRef?: string
): Promise<ISubscriptionInvoice | null> {
  return SubscriptionInvoiceModel.findOneAndUpdate(
    { providerInvoiceId },
    {
      $set: {
        status: "paid",
        paidAt,
        amountPaid: amountPaid ?? undefined,
        providerPaymentRef,
      },
    },
    { new: true }
  );
}

export async function markInvoiceFailed(
  providerInvoiceId: string,
  reason: string
): Promise<ISubscriptionInvoice | null> {
  return SubscriptionInvoiceModel.findOneAndUpdate(
    { providerInvoiceId },
    { $set: { status: "failed", failedAt: new Date(), failureReason: reason } },
    { new: true }
  );
}

export async function listUserInvoices(userId: string, opts: { page?: number; limit?: number } = {}) {
  const page = Math.max(1, opts.page || 1);
  const limit = Math.min(50, opts.limit || 20);
  const [data, total] = await Promise.all([
    SubscriptionInvoiceModel.find({ user: userId })
      .sort({ createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .lean(),
    SubscriptionInvoiceModel.countDocuments({ user: userId }),
  ]);
  return { data, total, page, limit, totalPages: Math.ceil(total / limit) };
}

export async function listSubscriptionInvoices(subscriptionId: string) {
  return SubscriptionInvoiceModel.find({ subscription: subscriptionId })
    .sort({ createdAt: -1 })
    .lean();
}
// src/modules/revenue/revenue.service.ts
import { Types } from "mongoose";
import SubscriptionInvoiceModel from "../subscription/subscriptionInvoice.model";
import SubscriptionModel from "../subscription/subscription.model";
import { AddonPurchaseModel } from "../addon/addon.model";
import OrderModel from "../order/order.model";
import {
  RevenueSummary,
  RevenueBreakdown,
  TimeseriesPoint,
  PlanRevenue,
  AddonRevenue,
  RevenueTransaction,
  TopSubscriber,
  ChurnStats,
} from "./revenue.interface";

const round2 = (n: number) => Math.round(n * 100) / 100;
const monthStart = (d = new Date()) =>
  new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1));
const nextMonthStart = (d = new Date()) =>
  new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1));
const lastMonthStart = (d = new Date()) =>
  new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - 1, 1));

// ═══════════════════════════════════════════════════════════════
// Internal helpers
// ═══════════════════════════════════════════════════════════════

async function computeMrr(): Promise<{ mrr: number; count: number }> {
  const subs = await SubscriptionModel.find({ status: "active" })
    .select("planSnapshot billingCycle")
    .lean();

  let mrr = 0;
  for (const s of subs as any[]) {
    const amount = Number(s.planSnapshot?.price?.amount || 0);
    const cycle = s.planSnapshot?.price?.billingCycle || s.billingCycle;
    if (cycle === "monthly") mrr += amount;
    else if (cycle === "yearly") mrr += amount / 12;
  }
  return { mrr: round2(mrr), count: subs.length };
}

async function computeRevenueInRange(from: Date, to: Date): Promise<RevenueBreakdown> {
  const [sub, addon, commission] = await Promise.all([
    SubscriptionInvoiceModel.aggregate([
      { $match: { status: "paid", paidAt: { $gte: from, $lt: to } } },
      { $group: { _id: null, total: { $sum: "$amountPaid" } } },
    ]),
    AddonPurchaseModel.aggregate([
      { $match: { status: { $ne: "refunded" }, createdAt: { $gte: from, $lt: to } } },
      { $group: { _id: null, total: { $sum: "$pricePaid" } } },
    ]),
    OrderModel.aggregate([
      { $match: { status: "paid", paidAt: { $gte: from, $lt: to } } },
      { $unwind: "$items" },
      { $match: { "items.productType": { $in: ["course", "digital_file", "coaching"] } } },
      { $group: { _id: null, total: { $sum: "$items.platformFee" } } },
    ]),
  ]);

  const s = round2(sub[0]?.total || 0);
  const a = round2(addon[0]?.total || 0);
  const c = round2(commission[0]?.total || 0);
  return { subscription: s, addon: a, commission: c, total: round2(s + a + c) };
}

async function computeStatusCounts(): Promise<Record<string, number>> {
  const rows = await SubscriptionModel.aggregate([
    { $group: { _id: "$status", count: { $sum: 1 } } },
  ]);
  const counts: Record<string, number> = {
    pending: 0, trialing: 0, active: 0, past_due: 0, canceled: 0, expired: 0,
  };
  rows.forEach((r: any) => { counts[r._id] = r.count; });
  return counts;
}

async function computeChurn(from: Date, to: Date): Promise<ChurnStats> {
  const [churned, atStart] = await Promise.all([
    SubscriptionModel.countDocuments({
      expiredAt: { $gte: from, $lt: to },
    }),
    SubscriptionModel.countDocuments({
      startDate: { $lt: from },
      $or: [{ expiredAt: null }, { expiredAt: { $exists: false } }, { expiredAt: { $gte: from } }],
      status: { $in: ["active", "past_due", "canceled", "trialing"] },
    }),
  ]);

  const churnRate = atStart > 0 ? round2((churned / atStart) * 100) : 0;
  return { churnedInPeriod: churned, atStartOfPeriod: atStart, churnRate };
}

// ═══════════════════════════════════════════════════════════════
// Public service
// ═══════════════════════════════════════════════════════════════

export const revenueService = {
  async getSummary(): Promise<RevenueSummary> {
    const now = new Date();
    const thisMonth = monthStart(now);
    const nextMonth = nextMonthStart(now);
    const lastMonth = lastMonthStart(now);

    const [
      { mrr, count: activeCount },
      revenueThisMonth,
      revenueLastMonth,
      churn,
      counts,
      allSub,
      allAddon,
      allCommission,
      newSubs,
      cancelledSubs,
    ] = await Promise.all([
      computeMrr(),
      computeRevenueInRange(thisMonth, nextMonth),
      computeRevenueInRange(lastMonth, thisMonth),
      computeChurn(thisMonth, nextMonth),
      computeStatusCounts(),
      SubscriptionInvoiceModel.aggregate([
        { $match: { status: "paid" } },
        { $group: { _id: null, total: { $sum: "$amountPaid" } } },
      ]).then((r) => round2(r[0]?.total || 0)),
      AddonPurchaseModel.aggregate([
        { $match: { status: { $ne: "refunded" } } },
        { $group: { _id: null, total: { $sum: "$pricePaid" } } },
      ]).then((r) => round2(r[0]?.total || 0)),
      OrderModel.aggregate([
        { $match: { status: "paid" } },
        { $unwind: "$items" },
        { $match: { "items.productType": { $in: ["course", "digital_file", "coaching"] } } },
        { $group: { _id: null, total: { $sum: "$items.platformFee" } } },
      ]).then((r) => round2(r[0]?.total || 0)),
      SubscriptionModel.countDocuments({ startDate: { $gte: thisMonth, $lt: nextMonth } }),
      SubscriptionModel.countDocuments({ canceledAt: { $gte: thisMonth, $lt: nextMonth } }),
    ]);

    const arr = round2(mrr * 12);
    const arpu = activeCount > 0 ? round2(mrr / activeCount) : 0;

    return {
      mrr,
      arr,
      arpu,
      activeSubs: counts.active,
      trialingSubs: counts.trialing,
      pastDueSubs: counts.past_due,
      canceledSubs: counts.canceled,
      expiredSubs: counts.expired,
      pendingSubs: counts.pending,
      revenueThisMonth,
      revenueLastMonth,
      newSubsThisMonth: newSubs,
      cancelledThisMonth: cancelledSubs,
      churn,
      revenueAllTime: {
        subscription: allSub,
        addon: allAddon,
        commission: allCommission,
        total: round2(allSub + allAddon + allCommission),
      },
      currency: "USD",
    };
  },

  async getTimeseries(days = 30): Promise<TimeseriesPoint[]> {
    const from = new Date();
    from.setUTCDate(from.getUTCDate() - days + 1);
    from.setUTCHours(0, 0, 0, 0);

    const [sub, addon, commission] = await Promise.all([
      SubscriptionInvoiceModel.aggregate([
        { $match: { status: "paid", paidAt: { $gte: from } } },
        {
          $group: {
            _id: { $dateToString: { format: "%Y-%m-%d", date: "$paidAt" } },
            total: { $sum: "$amountPaid" },
          },
        },
      ]),
      AddonPurchaseModel.aggregate([
        { $match: { status: { $ne: "refunded" }, createdAt: { $gte: from } } },
        {
          $group: {
            _id: { $dateToString: { format: "%Y-%m-%d", date: "$createdAt" } },
            total: { $sum: "$pricePaid" },
          },
        },
      ]),
      OrderModel.aggregate([
        { $match: { status: "paid", paidAt: { $gte: from } } },
        { $unwind: "$items" },
        { $match: { "items.productType": { $in: ["course", "digital_file", "coaching"] } } },
        {
          $group: {
            _id: { $dateToString: { format: "%Y-%m-%d", date: "$paidAt" } },
            total: { $sum: "$items.platformFee" },
          },
        },
      ]),
    ]);

    const map: Record<string, TimeseriesPoint> = {};
    const ensure = (date: string): TimeseriesPoint => {
      if (!map[date]) {
        map[date] = { date, subscription: 0, addon: 0, commission: 0, total: 0 };
      }
      return map[date];
    };

    for (let i = 0; i < days; i++) {
      const d = new Date(from);
      d.setUTCDate(d.getUTCDate() + i);
      ensure(d.toISOString().slice(0, 10));
    }

    sub.forEach((r: any) => { ensure(r._id).subscription += r.total; });
    addon.forEach((r: any) => { ensure(r._id).addon += r.total; });
    commission.forEach((r: any) => { ensure(r._id).commission += r.total; });

    return Object.values(map)
      .map((p) => ({
        ...p,
        subscription: round2(p.subscription),
        addon: round2(p.addon),
        commission: round2(p.commission),
        total: round2(p.subscription + p.addon + p.commission),
      }))
      .sort((a, b) => a.date.localeCompare(b.date));
  },

  async getByPlan(): Promise<PlanRevenue[]> {
    const subs = await SubscriptionModel.find({ status: "active" })
      .select("planSnapshot")
      .lean();

    const byPlan: Record<string, PlanRevenue> = {};
    for (const s of subs as any[]) {
      const planId = String(s.planSnapshot?.planId || "unknown");
      const name = s.planSnapshot?.name || "Unknown";
      if (!byPlan[planId]) byPlan[planId] = { planId, planName: name, subs: 0, mrr: 0 };
      byPlan[planId].subs += 1;
      const amount = Number(s.planSnapshot?.price?.amount || 0);
      const cycle = s.planSnapshot?.price?.billingCycle;
      if (cycle === "monthly") byPlan[planId].mrr += amount;
      else if (cycle === "yearly") byPlan[planId].mrr += amount / 12;
    }

    return Object.values(byPlan)
      .map((p) => ({ ...p, mrr: round2(p.mrr) }))
      .sort((a, b) => b.mrr - a.mrr);
  },

  async getByAddon(): Promise<AddonRevenue[]> {
    const rows = await AddonPurchaseModel.aggregate([
      { $match: { status: { $ne: "refunded" } } },
      {
        $group: {
          _id: "$addonSnapshot.addonId",
          addonName: { $first: "$addonSnapshot.name" },
          purchases: { $sum: 1 },
          totalRevenue: { $sum: "$pricePaid" },
        },
      },
      { $sort: { totalRevenue: -1 } },
      { $limit: 20 },
    ]);

    return rows.map((r: any) => ({
      addonId: r._id,
      addonName: r.addonName || "Unknown",
      purchases: r.purchases,
      totalRevenue: round2(r.totalRevenue),
    }));
  },

  async getRecentTransactions(limit = 20): Promise<RevenueTransaction[]> {
    const [invoices, addonPurchases, commissions] = await Promise.all([
      SubscriptionInvoiceModel.find({ status: "paid" })
        .sort({ paidAt: -1 })
        .limit(limit)
        .populate("user", "name email")
        .lean(),
      AddonPurchaseModel.find({ status: { $ne: "refunded" } })
        .sort({ createdAt: -1 })
        .limit(limit)
        .populate("user", "name email")
        .lean(),
      OrderModel.find({ status: "paid", "items.platformFee": { $gt: 0 } })
        .sort({ paidAt: -1 })
        .limit(limit)
        .populate("user", "name email")
        .lean(),
    ]);

    const combined: RevenueTransaction[] = [];

    invoices.forEach((i: any) => {
      combined.push({
        type: "subscription",
        id: String(i._id),
        user: i.user ? { _id: String(i.user._id), name: i.user.name, email: i.user.email } : null,
        amount: round2(i.amountPaid || i.amount),
        currency: i.currency,
        date: i.paidAt || i.createdAt,
        description: `Subscription ${i.invoiceNumber}`,
        status: i.status,
      });
    });

    addonPurchases.forEach((a: any) => {
      combined.push({
        type: "addon",
        id: String(a._id),
        user: a.user ? { _id: String(a.user._id), name: a.user.name, email: a.user.email } : null,
        amount: round2(a.pricePaid),
        currency: a.currency,
        date: a.createdAt,
        description: `Addon — ${a.addonSnapshot?.name || "Unknown"}`,
        status: a.status,
      });
    });

    commissions.forEach((o: any) => {
      const fee = (o.items as any[])
        .filter((it: any) => ["course", "digital_file", "coaching"].includes(it.productType))
        .reduce((sum: number, it: any) => sum + Number(it.platformFee || 0), 0);
      if (fee <= 0) return;
      combined.push({
        type: "commission",
        id: String(o._id),
        user: o.user ? { _id: String(o.user._id), name: o.user.name, email: o.user.email } : null,
        amount: round2(fee),
        currency: o.currency,
        date: o.paidAt || o.createdAt,
        description: `Platform fee — Order ${o.orderNumber}`,
        status: "paid",
      });
    });

    return combined
      .sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime())
      .slice(0, limit);
  },

  async getTopSubscribers(limit = 10): Promise<TopSubscriber[]> {
    const rows = await SubscriptionInvoiceModel.aggregate([
      { $match: { status: "paid" } },
      {
        $group: {
          _id: "$user",
          totalPaid: { $sum: "$amountPaid" },
          invoiceCount: { $sum: 1 },
          lastPaidAt: { $max: "$paidAt" },
        },
      },
      { $sort: { totalPaid: -1 } },
      { $limit: limit },
      {
        $lookup: {
          from: "users",
          localField: "_id",
          foreignField: "_id",
          as: "user",
        },
      },
      { $unwind: { path: "$user", preserveNullAndEmptyArrays: true } },
    ]);

    return rows.map((r: any) => ({
      userId: String(r._id),
      name: r.user?.name,
      email: r.user?.email,
      totalPaid: round2(r.totalPaid),
      invoiceCount: r.invoiceCount,
      lastPaidAt: r.lastPaidAt,
    }));
  },
};
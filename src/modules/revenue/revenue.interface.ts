// src/modules/revenue/revenue.interface.ts
export interface RevenueBreakdown {
  subscription: number;
  addon: number;
  commission: number;
  total: number;
}

export interface ChurnStats {
  churnedInPeriod: number;
  atStartOfPeriod: number;
  churnRate: number;
}

export interface RevenueSummary {
  mrr: number;
  arr: number;
  arpu: number;
  activeSubs: number;
  trialingSubs: number;
  pastDueSubs: number;
  canceledSubs: number;
  expiredSubs: number;
  pendingSubs: number;
  revenueThisMonth: RevenueBreakdown;
  revenueLastMonth: RevenueBreakdown;
  newSubsThisMonth: number;
  cancelledThisMonth: number;
  churn: ChurnStats;
  revenueAllTime: RevenueBreakdown;
  currency: string;
}

export interface TimeseriesPoint {
  date: string;
  subscription: number;
  addon: number;
  commission: number;
  total: number;
}

export interface PlanRevenue {
  planId: string;
  planName: string;
  subs: number;
  mrr: number;
}

export interface AddonRevenue {
  addonId: string;
  addonName: string;
  purchases: number;
  totalRevenue: number;
}

export interface RevenueTransaction {
  type: "subscription" | "addon" | "commission";
  id: string;
  user: { _id: string; name?: string; email?: string } | null;
  amount: number;
  currency: string;
  date: Date;
  description: string;
  status: string;
}

export interface TopSubscriber {
  userId: string;
  name?: string;
  email?: string;
  totalPaid: number;
  invoiceCount: number;
  lastPaidAt: Date;
}
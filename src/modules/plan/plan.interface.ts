// src/modules/plan/plan.interface.ts
import { Document } from "mongoose";
import { ICommissionPolicy } from "../product/product.interface";

export type PlanFeatureType = "boolean" | "number" | "text";
export type BillingCycle = "monthly" | "yearly" | "lifetime";
export type PlanAudience = "teacher" | "student" | "affiliate" | "all";

export interface IPlanPrice {
  amount: number;
  currency: string;
  billingCycle: BillingCycle;
}

export interface IPlanFeature {
  key: string;
  label: string;
  type: PlanFeatureType;
  value: boolean | number | string;
  tooltip?: string;
  icon?: string;
}

export interface IPlanLimits {
  maxCourses: number;
  maxStudents: number;
  maxTemplates: number;
  maxLandingPages: number;
  maxForms: number;
  maxAutomations: number;
  maxSalesPages: number;
  maxFunnels: number;
  maxEmailCampaigns: number;
  maxDigitalProducts: number;
  maxCoachingClients: number;
  maxCourseEnrollments: number;
  certificateEnabled: boolean;
  jobBoardAccess: boolean;
  aiCredits?: number;
}

export interface IPlan extends Document {
  name: string;
  slug: string;
  description: string;
  icon?: string;
  badge?: string;
  ctaText?: string;
  ctaUrl?: string;

  price: IPlanPrice;
  isActive: boolean;
  isFeatured: boolean;
  sortOrder: number;

  featureValues: Record<string, boolean | number | string>;

  features?: IPlanFeature[];
  limits?: IPlanLimits;

  // ⭐ NEW — affiliate commission policy (applies to every subscriber who
  //    arrived via a ref code). Defaults to disabled for backward compat.
  commissionPolicy?: ICommissionPolicy;

  stripePriceId?: string;
  stripeProductId?: string;
  paypalPlanId?: string;
  externalPriceSyncedAt?: Date;

  applicableTo: PlanAudience[];
  createdAt: Date;
  updatedAt: Date;
}
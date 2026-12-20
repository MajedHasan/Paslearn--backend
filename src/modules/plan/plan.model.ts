// src/modules/plan/plan.model.ts
import mongoose, { Schema } from "mongoose";
import { IPlan, PlanAudience } from "./plan.interface";

const LEGACY_SYNC_MAP: Record<string, string> = {
  max_courses: "maxCourses",
  max_students: "maxStudents",
  max_templates: "maxTemplates",
  max_landing_pages: "maxLandingPages",
  max_forms: "maxForms",
  max_automations: "maxAutomations",
  max_sales_pages: "maxSalesPages",
  max_funnels: "maxFunnels",
  max_email_campaigns: "maxEmailCampaigns",
  max_digital_products: "maxDigitalProducts",
  max_coaching_clients: "maxCoachingClients",
  max_course_enrollments: "maxCourseEnrollments",
  certificate_enabled: "certificateEnabled",
  job_board_access: "jobBoardAccess",
  ai_credits: "aiCredits",
};

const PlanFeatureSchema = new Schema(
  {
    key: { type: String, required: true, trim: true },
    label: { type: String, required: true, trim: true },
    type: { type: String, enum: ["boolean", "number", "text"], required: true },
    value: { type: Schema.Types.Mixed, required: true },
    tooltip: { type: String, trim: true },
    icon: { type: String, trim: true },
  },
  { _id: false }
);

const PriceSchema = new Schema(
  {
    amount: { type: Number, required: true, min: 0 },
    currency: { type: String, required: true, default: "USD", uppercase: true, trim: true },
    billingCycle: { type: String, enum: ["monthly", "yearly", "lifetime"], required: true },
  },
  { _id: false }
);

const LimitsSchema = new Schema(
  {
    maxCourses: { type: Number, default: 0 },
    maxStudents: { type: Number, default: 0 },
    maxTemplates: { type: Number, default: 0 },
    maxLandingPages: { type: Number, default: 0 },
    maxForms: { type: Number, default: 0 },
    maxAutomations: { type: Number, default: 0 },
    maxSalesPages: { type: Number, default: 0 },
    maxFunnels: { type: Number, default: 0 },
    maxEmailCampaigns: { type: Number, default: 0 },
    maxDigitalProducts: { type: Number, default: 0 },
    maxCoachingClients: { type: Number, default: 0 },
    maxCourseEnrollments: { type: Number, default: 0 },
    certificateEnabled: { type: Boolean, default: false },
    jobBoardAccess: { type: Boolean, default: false },
    aiCredits: { type: Number, default: 0 },
  },
  { _id: false }
);

// ⭐ NEW — affiliate commission policy schema for plans
const CommissionPolicySchema = new Schema(
  {
    enabled: { type: Boolean, default: false },
    type: { type: String, enum: ["one_time", "recurring"], default: "one_time" },
    valueType: { type: String, enum: ["percent", "flat"], default: "percent" },
    value: { type: Number, default: 0, min: 0 },
    duration: { type: String, enum: ["lifetime", "fixed_months"], default: "lifetime" },
    durationMonths: { type: Number },
  },
  { _id: false }
);

const PlanSchema = new Schema<IPlan>(
  {
    name: { type: String, required: true, trim: true },
    slug: { type: String, required: true, unique: true, lowercase: true, trim: true, index: true },
    description: { type: String, default: "" },
    icon: { type: String, trim: true },
    badge: { type: String, trim: true },
    ctaText: { type: String, trim: true },
    ctaUrl: { type: String, trim: true },

    price: { type: PriceSchema, required: true },
    isActive: { type: Boolean, default: true, index: true },
    isFeatured: { type: Boolean, default: false },
    sortOrder: { type: Number, default: 0, index: true },

    featureValues: { type: Schema.Types.Mixed, default: {} },
    features: { type: [PlanFeatureSchema], default: [] },
    limits: { type: LimitsSchema, default: () => ({}) },

    // ⭐ Affiliate commission policy
    commissionPolicy: { type: CommissionPolicySchema, default: () => ({ enabled: false }) },

    stripePriceId: { type: String, index: true, sparse: true },
    stripeProductId: { type: String },
    paypalPlanId: { type: String, index: true, sparse: true },
    externalPriceSyncedAt: { type: Date },

    applicableTo: {
      type: [String],
      enum: ["teacher", "student", "affiliate", "all"],
      default: ["teacher", "student"],
      validate: {
        validator: (v: PlanAudience[]) => v.length > 0,
        message: "At least one audience required",
      },
    },
  },
  { timestamps: true, versionKey: false }
);

PlanSchema.index({ isActive: 1, sortOrder: 1 });

PlanSchema.pre("validate", function (next) {
  if (this.features && this.features.length > 0) {
    for (const f of this.features) {
      if (f.type === "boolean" && typeof f.value !== "boolean") {
        return next(new Error(`Feature "${f.key}" must be boolean`));
      }
      if (f.type === "number" && typeof f.value !== "number") {
        return next(new Error(`Feature "${f.key}" must be number`));
      }
    }
  }
  next();
});

PlanSchema.pre("save", function (next) {
  if (this.featureValues && Object.keys(this.featureValues).length > 0) {
    if (!this.limits) this.limits = {} as any;
    for (const [fvKey, limitKey] of Object.entries(LEGACY_SYNC_MAP)) {
      if (this.featureValues[fvKey] !== undefined) {
        (this.limits as any)[limitKey] = this.featureValues[fvKey];
      }
    }
  }

  if (this.isModified("price")) {
    (this as any).stripePriceId = undefined;
    (this as any).stripeProductId = undefined;
    (this as any).paypalPlanId = undefined;
    (this as any).externalPriceSyncedAt = undefined;
  }

  next();
});

export default mongoose.model<IPlan>("Plan", PlanSchema);
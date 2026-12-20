// src/modules/plan/plan.service.ts
import PlanModel from "./plan.model";
import SubscriptionModel from "../subscription/subscription.model";
import { IPlan, IPlanLimits } from "./plan.interface";
import { AppError } from "../../utils/appError";

function normalizeLimits(limits?: Partial<IPlanLimits>): IPlanLimits {
  return {
    maxCourses: limits?.maxCourses ?? 0,
    maxStudents: limits?.maxStudents ?? 0,
    maxTemplates: limits?.maxTemplates ?? 0,
    maxLandingPages: limits?.maxLandingPages ?? 0,
    maxForms: limits?.maxForms ?? 0,
    maxAutomations: limits?.maxAutomations ?? 0,
    maxSalesPages: limits?.maxSalesPages ?? 0,
    maxFunnels: limits?.maxFunnels ?? 0,
    maxEmailCampaigns: limits?.maxEmailCampaigns ?? 0,
    maxDigitalProducts: limits?.maxDigitalProducts ?? 0,
    maxCoachingClients: limits?.maxCoachingClients ?? 0,
    maxCourseEnrollments: limits?.maxCourseEnrollments ?? 0,
    certificateEnabled: limits?.certificateEnabled ?? false,
    jobBoardAccess: limits?.jobBoardAccess ?? false,
    aiCredits: limits?.aiCredits ?? 0,
  };
}

export async function createPlan(payload: Partial<IPlan>): Promise<IPlan> {
  const existing = await PlanModel.findOne({ slug: payload.slug });
  if (existing) throw new AppError(`Plan with slug "${payload.slug}" already exists`, 409);

  const plan = await PlanModel.create({
    ...payload,
    featureValues: payload.featureValues || {},
    limits: payload.limits ? normalizeLimits(payload.limits) : undefined,
  });
  return plan;
}

export async function getAllPlans(filter: Record<string, any> = {}): Promise<IPlan[]> {
  return PlanModel.find(filter).sort({ sortOrder: 1, createdAt: -1 }).lean() as unknown as IPlan[];
}

export async function getActivePlans(role?: string): Promise<IPlan[]> {
  const query: any = { isActive: true };
  if (role) query.applicableTo = { $in: ["all", role] };
  return PlanModel.find(query).sort({ sortOrder: 1 }).lean() as unknown as IPlan[];
}

export async function getPlanById(id: string): Promise<IPlan | null> {
  return PlanModel.findById(id).lean();
}

export async function getPlanBySlug(slug: string): Promise<IPlan | null> {
  return PlanModel.findOne({ slug }).lean();
}

export async function updatePlan(id: string, payload: Partial<IPlan>): Promise<IPlan | null> {
  const plan = await PlanModel.findById(id);
  if (!plan) return null;

  if (payload.slug && payload.slug !== plan.slug) {
    const dup = await PlanModel.findOne({ slug: payload.slug, _id: { $ne: id } });
    if (dup) throw new AppError(`Plan with slug "${payload.slug}" already exists`, 409);
  }

  if (payload.featureValues) {
    plan.featureValues = { ...(plan.featureValues || {}), ...payload.featureValues };
  }

  if (payload.limits) {
    plan.limits = normalizeLimits(payload.limits) as any;
  }

  const { featureValues, limits, ...rest } = payload as any;
  Object.assign(plan, rest);

  await plan.save();
  return plan.toObject() as any;
}

/**
 * ⭐ Delete is only allowed if no active subscribers exist.
 * Otherwise admin must deactivate first.
 */
export async function deletePlan(id: string): Promise<IPlan | null> {
  const activeSubs = await SubscriptionModel.countDocuments({
    plan: id,
    status: { $in: ["pending", "trialing", "active", "past_due", "canceled"] },
  });
  if (activeSubs > 0) {
    throw new AppError(
      `Cannot delete — ${activeSubs} active subscriber${activeSubs === 1 ? "" : "s"} on this plan. Deactivate the plan instead so new signups stop while existing subscribers keep access.`,
      409
    );
  }
  return PlanModel.findByIdAndDelete(id).lean() as any;
}

export async function togglePlanActive(id: string): Promise<IPlan | null> {
  const plan = await PlanModel.findById(id);
  if (!plan) throw new AppError("Plan not found", 404);
  plan.isActive = !plan.isActive;
  await plan.save();
  return plan.toObject() as any;
}

export function buildPlanSnapshot(plan: IPlan) {
  return {
    planId: String(plan._id),
    name: plan.name,
    slug: plan.slug,
    price: { ...plan.price },
    featureValues: { ...plan.featureValues },
    applicableTo: [...plan.applicableTo],
    snapshotAt: new Date(),
  };
}
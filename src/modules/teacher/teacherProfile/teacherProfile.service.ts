// src/modules/teacher/teacherProfile/teacherProfile.service.ts
import TeacherProfileModel from "./teacherProfile.model";
import PlanModel from "../../plan/plan.model";
import { createSubscription } from "../../subscription/subscription.service";
import { ITeacherProfile } from "./teacherProfile.interface";

interface ApplicationPayload {
  user: string;
  domain?: string;
  academicCareer?: any;
  certificates?: any;
  reference?: string;
  recommendation?: string;
  recommendationImage?: string;
  customFields?: any;
  selectedPlan?: string;
  selectedTemplate?: string;
  photo?: string;
}

export async function createTeacherApplication(
  payload: ApplicationPayload
): Promise<ITeacherProfile> {
  const existing = await TeacherProfileModel.findOne({ user: payload.user });
  if (existing) {
    throw new Error("Teacher profile already exists for this user");
  }

  let status: ITeacherProfile["status"] = "active";

  if (payload.selectedPlan) {
    const plan: any = await PlanModel.findById(payload.selectedPlan);
    if (!plan) throw new Error("Selected plan not found");

    if (plan.price.amount > 0) {
      // ⭐ Paid plan — mark profile pending. Subscription will be created
      //    by POST /subscriptions/checkout during the payment step.
      status = "pending_payment";
    } else {
      // ⭐ Free plan — activate immediately.
      await createSubscription(
        payload.user,
        payload.selectedPlan,
        plan.price.billingCycle
      );
    }
  }

  const teacherProfile = await TeacherProfileModel.create({
    user: payload.user,
    domain: payload.domain,
    academicCareer: payload.academicCareer,
    certificates: payload.certificates,
    reference: payload.reference,
    recommendation: payload.recommendation,
    recommendationImage: payload.recommendationImage,
    customFields: payload.customFields,
    selectedPlan: payload.selectedPlan,
    selectedTemplate: payload.selectedTemplate,
    photo: payload.photo,
    status,
  });

  return teacherProfile;
}

export async function getTeacherProfile(userId: string) {
  return TeacherProfileModel.findOne({ user: userId })
    .populate("user", "name email profileImageUrl")
    .populate("selectedPlan")
    .populate("selectedTemplate")
    .lean();
}

export async function updateTeacherProfile(
  userId: string,
  data: Partial<ITeacherProfile>
) {
  return TeacherProfileModel.findOneAndUpdate({ user: userId }, data, {
    new: true,
  }).lean();
}
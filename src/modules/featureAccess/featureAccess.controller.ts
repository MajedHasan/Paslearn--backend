// src/modules/featureAccess/featureAccess.controller.ts
import { Request, Response, NextFunction } from "express";
import CourseModel from "../course/course.model";
import EnrollmentModel from "../course/enrollment/enrollment.model";
import { getEffectiveFeatures } from "./effectiveFeatures.service";
import { getCachedFeatures, invalidateUserCache } from "./featureCache";
import { checkQuota } from "./featureGate";

export const featureAccessController = {
  async getMine(req: Request, res: Response, next: NextFunction) {
    try {
      const userId = (req as any).user.sub;
      const effective = await getCachedFeatures(userId);

      const [courseCount, studentCount] = await Promise.all([
        CourseModel.countDocuments({ teacher: userId, deletedAt: null }).catch(() => 0),
        EnrollmentModel.countDocuments({ teacher: userId, status: "active" }).catch(() => 0),
      ]);

      const quotas: Record<string, any> = {};
      const quotaKeys = ["max_courses", "max_students", "max_digital_products"];
      for (const k of quotaKeys) {
        const usage = k === "max_courses" ? courseCount : k === "max_students" ? studentCount : 0;
        quotas[k] = await checkQuota(userId, k, usage);
      }

      res.json({
        success: true,
        data: {
          ...effective,
          usage: { courses: courseCount, students: studentCount },
          quotas,
        },
      });
    } catch (err) { next(err); }
  },

  async resolveForUser(req: Request, res: Response, next: NextFunction) {
    try {
      const effective = await getEffectiveFeatures(req.params.userId);
      res.json({ success: true, data: effective });
    } catch (err) { next(err); }
  },

  async invalidateUser(req: Request, res: Response, next: NextFunction) {
    try {
      invalidateUserCache(req.params.userId);
      res.json({ success: true, message: "Cache invalidated" });
    } catch (err) { next(err); }
  },
};
// src/modules/cron/jobs/addonExpiry.job.ts
import { registerCronJob } from "../cron.registry";
import { AddonPurchaseModel } from "../../addon/addon.model";
import { invalidateUserCache } from "../../featureAccess/featureCache";

registerCronJob({
  name: "addon.purchases.expiry",
  description: "Mark active addon purchases past their endDate as expired",
  schedule: "15 * * * *", // hourly at :15
  enabled: true,
  tags: ["addon", "expiry"],
  runCount: 0,
  errorCount: 0,
  history: [],
  handler: async () => {
    const now = new Date();
    const expired = await AddonPurchaseModel.find({
      status: "active",
      endDate: { $lte: now },
    }).select("user");

    if (expired.length === 0) return { expired: 0 };

    const userIds = new Set<string>();
    for (const p of expired) {
      userIds.add(String(p.user));
      p.status = "expired";
      await p.save();
    }
    for (const uid of userIds) invalidateUserCache(uid);

    return { expired: expired.length, users: userIds.size };
  },
});
// src/modules/cron/jobs/subscriptionDunning.job.ts
import { registerCronJob } from "../cron.registry";
import SubscriptionModel from "../../subscription/subscription.model";
import { processPastDueExpiry } from "../../subscription/subscription.lifecycle";
import { platformSettingsService } from "../../platform-settings/settings.service";

registerCronJob({
  name: "subscription.dunning",
  description:
    "Expires past_due subscriptions past the grace period. Logs payment retry candidates for Phase 4 provider integration.",
  schedule: "0 */6 * * *", // every 6 hours
  enabled: true,
  tags: ["subscription", "billing", "dunning"],
  runCount: 0,
  errorCount: 0,
  history: [],
  handler: async () => {
    const settings: any = await platformSettingsService.get();
    const graceDays = Number(settings?.subscriptions?.gracePeriodDays ?? 3);

    const result = await processPastDueExpiry(graceDays);

    if (result.retryNeeded.length > 0) {
      console.log(
        `[cron.subscription.dunning] ${result.retryNeeded.length} retry candidates — Phase 4 webhooks will charge these`
      );

      // Bump nextDunningAt so we don't spam
      await SubscriptionModel.updateMany(
        { _id: { $in: result.retryNeeded } },
        {
          $set: { nextDunningAt: new Date(Date.now() + 24 * 60 * 60 * 1000) },
          $inc: { dunningAttempts: 1 },
        }
      );
    }

    if (result.expired > 0) {
      console.log(
        `[cron.subscription.dunning] expired ${result.expired} past_due subscriptions`
      );
    }

    return {
      expired: result.expired,
      expiredIds: result.expiredIds.slice(0, 20),
      retryNeeded: result.retryNeeded.length,
      retryIds: result.retryNeeded.slice(0, 20),
      graceDays,
    };
  },
});
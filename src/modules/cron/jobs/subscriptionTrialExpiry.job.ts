// src/modules/cron/jobs/subscriptionTrialExpiry.job.ts
import { registerCronJob } from "../cron.registry";
import {
  processExpiredTrials,
  processPendingCancellations,
} from "../../subscription/subscription.lifecycle";

registerCronJob({
  name: "subscription.trial.expiry",
  description:
    "Expires trials past their trialEndsAt (no payment attached) and canceled subscriptions past currentPeriodEnd",
  schedule: "0 * * * *", // hourly
  enabled: true,
  tags: ["subscription", "lifecycle"],
  runCount: 0,
  errorCount: 0,
  history: [],
  handler: async () => {
    const trials = await processExpiredTrials();
    const cancellations = await processPendingCancellations();

    if (trials.expired > 0 || cancellations.expired > 0) {
      console.log(
        `[cron.subscription.trial.expiry] expired ${trials.expired} trials, ${cancellations.expired} cancellations`
      );
    }

    return {
      trialsExpired: trials.expired,
      cancellationsExpired: cancellations.expired,
      trialIds: trials.expiredIds.slice(0, 20),
      cancellationIds: cancellations.expiredIds.slice(0, 20),
    };
  },
});
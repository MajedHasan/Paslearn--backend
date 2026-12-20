// src/modules/cron/jobs/trialEndingReminder.job.ts
import { registerCronJob } from "../cron.registry";
import SubscriptionModel from "../../subscription/subscription.model";
import { sendTrialEndingEmail } from "../../subscription/subscriptionEmail.service";

/**
 * Sends "trial ending" reminder emails at the 3-day and 1-day marks.
 *
 * - Runs daily at 10am server time.
 * - Uses metadata flags on the subscription to prevent duplicate sends:
 *     metadata.trialReminder3DaysSentAt  → set when the 3-day email goes out
 *     metadata.trialReminder1DaySentAt   → set when the 1-day email goes out
 * - Idempotent: if the cron runs twice in a day, only one email fires.
 * - Order matters: 1-day is checked first so a teacher who enters the
 *   3-day window with only 1 day left gets the urgent email (not the gentle one).
 */
registerCronJob({
  name: "subscription.trial.reminder",
  description: "Send trial-ending reminder emails at 3 days and 1 day",
  schedule: "0 10 * * *",
  enabled: true,
  tags: ["subscription", "email", "trial"],
  runCount: 0,
  errorCount: 0,
  history: [],
  handler: async () => {
    const now = new Date();
    const in3Days = new Date(now.getTime() + 3 * 86_400_000);

    const subs = await SubscriptionModel.find({
      status: "trialing",
      trialEndsAt: { $gt: now, $lte: in3Days },
    });

    let sent3Day = 0;
    let sent1Day = 0;
    let failed = 0;

    for (const sub of subs) {
      try {
        const trialEnd = sub.trialEndsAt ? new Date(sub.trialEndsAt) : null;
        if (!trialEnd) continue;

        const msLeft = trialEnd.getTime() - now.getTime();
        const daysLeft = Math.ceil(msLeft / 86_400_000);

        const meta: any = sub.metadata || {};

        if (daysLeft <= 1 && !meta.trialReminder1DaySentAt) {
          await sendTrialEndingEmail(sub, daysLeft);
          sub.metadata = { ...meta, trialReminder1DaySentAt: new Date().toISOString() };
          sub.markModified("metadata");
          await sub.save();
          sent1Day++;
        } else if (daysLeft <= 3 && !meta.trialReminder3DaysSentAt) {
          await sendTrialEndingEmail(sub, daysLeft);
          sub.metadata = { ...meta, trialReminder3DaysSentAt: new Date().toISOString() };
          sub.markModified("metadata");
          await sub.save();
          sent3Day++;
        }
      } catch (err: any) {
        failed++;
        console.error(
          `[cron.trial.reminder] failed for sub ${sub._id}:`,
          err?.message
        );
      }
    }

    if (sent3Day > 0 || sent1Day > 0 || failed > 0) {
      console.log(
        `[cron.trial.reminder] 3-day: ${sent3Day}, 1-day: ${sent1Day}, failed: ${failed}`
      );
    }

    return {
      scanned: subs.length,
      sent3Day,
      sent1Day,
      failed,
    };
  },
});
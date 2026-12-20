// src/modules/cron/jobs/usageReset.job.ts
import { registerCronJob } from "../cron.registry";
import { resetAllMeters } from "../../usage/usageMeter.service";

registerCronJob({
  name: "usage.monthly.reset",
  description:
    "Resets consumable usage meters (e.g. AI credits) at the start of each UTC month",
  schedule: "5 0 1 * *", // 00:05 UTC on the 1st of every month
  enabled: true,
  tags: ["usage", "billing"],
  runCount: 0,
  errorCount: 0,
  history: [],
  handler: async () => {
    const result = await resetAllMeters();
    console.log(`[cron.usage.monthly.reset] reset ${result.reset} meters`);
    return result;
  },
});
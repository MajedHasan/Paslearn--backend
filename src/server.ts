// src/server.ts
// ------------------ For Real VPS Server ------------------
// import mongoose from "mongoose";
// import app from "./app";
// import config from "./config";
// import logger from "./utils/logger";
// ... (commented VPS block unchanged)

// ------------------ For Serverless Server (Like Vercel) ------------------
import app from "./app";
import logger from "./utils/logger";
import { cronService } from "./modules/cron/cron.service";

// ⭐ Register all cron jobs before starting.
// Each job self-registers when its file is imported.
import "./modules/cron/jobs/courseRetentionCleanup.job";
import "./modules/cron/jobs/promoteCommissions.job";
import "./modules/cron/jobs/teacherPayouts.job";
import "./modules/cron/jobs/subscriptionTrialExpiry.job";
import "./modules/cron/jobs/subscriptionDunning.job";
import "./modules/cron/jobs/trialEndingReminder.job";   // ⭐ NEW
import "./modules/cron/jobs/addonExpiry.job";           // ⭐ from previous batch
import "./modules/cron/jobs/usageReset.job";
// When you add more jobs later, just import them here:
// import "./modules/cron/jobs/aiBatchJob.job";
// import "./modules/cron/jobs/emailDigest.job";

const port = process.env.PORT || 5001;

const server = app.listen(port, () => {
  logger.info(`Server running on port ${port}`);
});

// start the scheduler
cronService.startAll();

process.on("SIGTERM", () => {
  logger.info("SIGTERM received");
  cronService.stopAll();
  server.close(() => {
    logger.info("Server closed");
    process.exit(0);
  });
});
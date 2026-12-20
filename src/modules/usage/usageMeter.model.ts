// src/modules/usage/usageMeter.model.ts
import mongoose, { Schema } from "mongoose";
import { IUsageMeter } from "./usageMeter.interface";

const UsageMeterSchema = new Schema<IUsageMeter>(
  {
    user: { type: Schema.Types.ObjectId, ref: "User", required: true, index: true },
    featureKey: { type: String, required: true, trim: true, index: true },
    period: { type: String, required: true, index: true }, // "2026-11"
    used: { type: Number, default: 0, min: 0 },
    limitSnapshot: { type: Number, default: 0, min: 0 },
    lastResetAt: { type: Date, required: true, default: Date.now },
  },
  { timestamps: true, versionKey: false }
);

// One meter per (user, feature, month)
UsageMeterSchema.index(
  { user: 1, featureKey: 1, period: 1 },
  { unique: true }
);

// For monthly reset cron
UsageMeterSchema.index({ period: 1 });

export default mongoose.model<IUsageMeter>("UsageMeter", UsageMeterSchema);
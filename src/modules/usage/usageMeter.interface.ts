// src/modules/usage/usageMeter.interface.ts
import { Document, Types } from "mongoose";

export interface IUsageMeter extends Document {
  user: Types.ObjectId;
  featureKey: string;         // e.g. "ai_credits"
  period: string;             // "YYYY-MM" — UTC month bucket
  used: number;               // consumed this period
  limitSnapshot: number;      // limit at period start (for reporting)
  lastResetAt: Date;
  createdAt: Date;
  updatedAt: Date;
}

export interface ConsumeResult {
  allowed: boolean;
  used: number;
  limit: number;
  remaining: number;
  unlimited: boolean;
}
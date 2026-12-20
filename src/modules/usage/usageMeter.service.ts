// src/modules/usage/usageMeter.service.ts
import { Types } from "mongoose";
import UsageMeterModel from "./usageMeter.model";
import { IUsageMeter, ConsumeResult } from "./usageMeter.interface";
import { getCachedFeatures } from "../featureAccess/featureCache";
import { AppError } from "../../utils/appError";
import UserModel from "../../models/user.model";

/**
 * UTC month bucket for the current period, e.g. "2026-11"
 */
export function currentPeriod(): string {
  const now = new Date();
  return `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}`;
}

/**
 * Read the live limit for a feature from the cached effective features.
 * Returns:
 *   - number > 0  → real limit
 *   - number === 0 → unlimited (convention)
 *   - null         → feature not defined for user
 */
async function getLiveLimit(userId: string, featureKey: string): Promise<number | null> {
  const features = await getCachedFeatures(userId);
  const v = features.raw[featureKey];
  if (typeof v !== "number") return null;
  return v;
}

// ═══════════════════════════════════════════════════════════════
// Read
// ═══════════════════════════════════════════════════════════════

/**
 * Get the meter for the current period. Creates lazily if missing.
 * If a meter exists from a previous period, resets it lazily.
 */
export async function getOrCreateMeter(
  userId: string,
  featureKey: string
): Promise<IUsageMeter> {
  const period = currentPeriod();
  const limit = await getLiveLimit(userId, featureKey);
  if (limit === null) {
    throw new AppError(`Feature "${featureKey}" is not defined`, 400);
  }

  // Try existing current-period meter
  const existing = await UsageMeterModel.findOne({
    user: userId,
    featureKey,
    period,
  });
  if (existing) {
    // Refresh snapshot if plan changed mid-period
    if (existing.limitSnapshot !== limit) {
      existing.limitSnapshot = limit;
      await existing.save();
    }
    return existing;
  }

  // Look for an old meter (lazy reset via upsert)
  const created = await UsageMeterModel.findOneAndUpdate(
    { user: userId, featureKey, period },
    {
      $setOnInsert: {
        user: new Types.ObjectId(userId),
        featureKey,
        period,
        used: 0,
        lastResetAt: new Date(),
      },
      $set: { limitSnapshot: limit },
    },
    { upsert: true, new: true }
  );
  return created;
}

export async function getUsage(userId: string, featureKey: string): Promise<{
  used: number;
  limit: number;
  remaining: number;
  unlimited: boolean;
  period: string;
}> {
  const meter = await getOrCreateMeter(userId, featureKey);
  const limit = meter.limitSnapshot || 0;
  return {
    used: meter.used,
    limit,
    remaining: limit === 0 ? -1 : Math.max(0, limit - meter.used),
    unlimited: limit === 0,
    period: meter.period,
  };
}

export async function listUserUsage(userId: string) {
  const period = currentPeriod();
  const meters = await UsageMeterModel.find({ user: userId, period }).lean();
  // Enrich with live limits
  const features = await getCachedFeatures(userId);
  return meters.map((m: any) => {
    const liveLimit = features.raw[m.featureKey];
    const limit = typeof liveLimit === "number" ? liveLimit : m.limitSnapshot;
    return {
      featureKey: m.featureKey,
      used: m.used,
      limit,
      remaining: limit === 0 ? -1 : Math.max(0, limit - m.used),
      unlimited: limit === 0,
      period: m.period,
      lastResetAt: m.lastResetAt,
    };
  });
}

// ═══════════════════════════════════════════════════════════════
// Consume (the important one)
// ═══════════════════════════════════════════════════════════════

/**
 * Atomically consume `amount` credits. Throws if it would exceed the live limit.
 *
 * Uses an optimistic lock pattern:
 *   1. Read current meter
 *   2. Verify (used + amount) <= liveLimit
 *   3. Atomic increment conditional on `used` not having changed
 *   4. Retry once on conflict
 *
 * For AI credits this is plenty safe — single teacher per meter.
 * For high-concurrency, swap to $expr-based findOneAndUpdate.
 */
export async function consume(
  userId: string,
  featureKey: string,
  amount: number
): Promise<ConsumeResult> {
  if (amount <= 0) {
    throw new AppError("Consume amount must be positive", 400);
  }

  const period = currentPeriod();
  const liveLimit = await getLiveLimit(userId, featureKey);
  if (liveLimit === null) {
    throw new AppError(`Feature "${featureKey}" is not defined`, 400);
  }

  // Unlimited
  if (liveLimit === 0) {
    const meter = await UsageMeterModel.findOneAndUpdate(
      { user: userId, featureKey, period },
      {
        $inc: { used: amount },
        $setOnInsert: {
          user: new Types.ObjectId(userId),
          featureKey,
          period,
          limitSnapshot: 0,
          lastResetAt: new Date(),
        },
      },
      { upsert: true, new: true }
    );
    return {
      allowed: true,
      used: meter?.used ?? amount,
      limit: 0,
      remaining: -1,
      unlimited: true,
    };
  }

  // Attempt 1
  const current = await UsageMeterModel.findOne({ user: userId, featureKey, period });

  if (!current) {
    // Create with the consumed amount directly
    if (amount > liveLimit) {
      throw new AppError(
        `Insufficient ${featureKey}: you requested ${amount}, your limit is ${liveLimit}`,
        429
      );
    }
    const created = await UsageMeterModel.create({
      user: new Types.ObjectId(userId),
      featureKey,
      period,
      used: amount,
      limitSnapshot: liveLimit,
      lastResetAt: new Date(),
    });
    return {
      allowed: true,
      used: created.used,
      limit: liveLimit,
      remaining: Math.max(0, liveLimit - created.used),
      unlimited: false,
    };
  }

  // Meter exists — check
  if (current.used + amount > liveLimit) {
    throw new AppError(
      `Insufficient ${featureKey}: ${current.used}/${liveLimit} used, requested ${amount}`,
      429
    );
  }

  // Atomic conditional increment (prevents race)
  const updated = await UsageMeterModel.findOneAndUpdate(
    {
      _id: current._id,
      used: current.used, // optimistic lock
    },
    { $inc: { used: amount } },
    { new: true }
  );

  if (!updated) {
    // Conflict — retry once
    const retry = await UsageMeterModel.findOne({ _id: current._id });
    if (!retry || retry.used + amount > liveLimit) {
      throw new AppError(
        `Insufficient ${featureKey}: ${retry?.used ?? 0}/${liveLimit} used`,
        429
      );
    }
    const retried = await UsageMeterModel.findOneAndUpdate(
      { _id: current._id, used: retry.used },
      { $inc: { used: amount } },
      { new: true }
    );
    if (!retried) {
      throw new AppError("Usage conflict — try again", 409);
    }
    return {
      allowed: true,
      used: retried.used,
      limit: liveLimit,
      remaining: Math.max(0, liveLimit - retried.used),
      unlimited: false,
    };
  }

  return {
    allowed: true,
    used: updated.used,
    limit: liveLimit,
    remaining: Math.max(0, liveLimit - updated.used),
    unlimited: false,
  };
}

/**
 * Refund credits — used when an operation fails after consume() succeeded.
 * e.g. AI call errored out — give the credits back.
 */
export async function refund(
  userId: string,
  featureKey: string,
  amount: number
): Promise<ConsumeResult> {
  if (amount <= 0) throw new AppError("Refund amount must be positive", 400);
  const period = currentPeriod();
  const liveLimit = (await getLiveLimit(userId, featureKey)) ?? 0;

  const updated = await UsageMeterModel.findOneAndUpdate(
    { user: userId, featureKey, period },
    { $inc: { used: -amount } },
    { new: true }
  );

  const used = Math.max(0, updated?.used ?? 0);
  if (updated && used < 0) {
    updated.used = 0;
    await updated.save();
  }

  return {
    allowed: true,
    used,
    limit: liveLimit,
    remaining: liveLimit === 0 ? -1 : Math.max(0, liveLimit - used),
    unlimited: liveLimit === 0,
  };
}

// ═══════════════════════════════════════════════════════════════
// Admin operations
// ═══════════════════════════════════════════════════════════════

export async function adminSetUsed(
  userId: string,
  featureKey: string,
  used: number
): Promise<IUsageMeter> {
  if (used < 0) throw new AppError("used must be >= 0", 400);
  const period = currentPeriod();
  const limit = (await getLiveLimit(userId, featureKey)) ?? 0;

  const meter = await UsageMeterModel.findOneAndUpdate(
    { user: userId, featureKey, period },
    {
      $set: { used, limitSnapshot: limit, lastResetAt: new Date() },
      $setOnInsert: {
        user: new Types.ObjectId(userId),
        featureKey,
        period,
      },
    },
    { upsert: true, new: true }
  );
  return meter;
}

// ═══════════════════════════════════════════════════════════════
// Reset
// ═══════════════════════════════════════════════════════════════

/**
 * Called by the monthly reset cron. Finds all meters whose `period` is
 * not the current one and zeroes their `used`.
 *
 * Note: we do NOT delete meters — we update period so historical data stays.
 * We do NOT recompute limitSnapshot here because `getOrCreateMeter` and `consume`
 * always use live limits. The snapshot here is only for reporting.
 */
export async function resetAllMeters(): Promise<{ reset: number }> {
  const period = currentPeriod();
  const result = await UsageMeterModel.updateMany(
    { period: { $ne: period } },
    {
      $set: {
        period,
        used: 0,
        lastResetAt: new Date(),
        limitSnapshot: 0, // will be refreshed on next read
      },
    }
  );
  return { reset: result.modifiedCount };
}

// ═══════════════════════════════════════════════════════════════
// Live quota helpers (cumulative features)
// ═══════════════════════════════════════════════════════════════

/**
 * Check a cumulative quota (courses, students, storage) via caller-provided count.
 */
export async function checkCumulativeQuota(
  userId: string,
  featureKey: string,
  currentUsage: number
): Promise<{
  allowed: boolean;
  limit: number;
  used: number;
  remaining: number;
  unlimited: boolean;
}> {
  const liveLimit = await getLiveLimit(userId, featureKey);
  if (liveLimit === null) {
    return { allowed: false, limit: 0, used: currentUsage, remaining: 0, unlimited: false };
  }
  if (liveLimit === 0) {
    return { allowed: true, limit: 0, used: currentUsage, remaining: -1, unlimited: true };
  }
  return {
    allowed: currentUsage < liveLimit,
    limit: liveLimit,
    used: currentUsage,
    remaining: Math.max(0, liveLimit - currentUsage),
    unlimited: false,
  };
}


// ═══════════════════════════════════════════════════════════════
// ⭐ Admin — list all users with usage in current period
// ═══════════════════════════════════════════════════════════════

export async function listAllUsage(params: {
  featureKey?: string;
  search?: string;
  page?: number;
  limit?: number;
}): Promise<{
  data: Array<{
    user: { _id: string; name?: string; email?: string; role?: string };
    meters: Array<{
      featureKey: string;
      used: number;
      limitSnapshot: number;
      period: string;
    }>;
  }>;
  total: number;
  page: number;
  limit: number;
  totalPages: number;
  period: string;
}> {
  const period = currentPeriod();
  const page = Math.max(1, params.page || 1);
  const limit = Math.min(100, params.limit || 20);
  const skip = (page - 1) * limit;

  const match: any = { period };
  if (params.featureKey && params.featureKey !== "all") {
    match.featureKey = params.featureKey;
  }

  if (params.search && params.search.trim()) {
    const users = await UserModel.find({
      $or: [
        { email: { $regex: params.search.trim(), $options: "i" } },
        { name: { $regex: params.search.trim(), $options: "i" } },
      ],
    })
      .select("_id")
      .limit(200)
      .lean();
    match.user = { $in: users.map((u: any) => u._id) };
  }

  const pipeline: any[] = [
    { $match: match },
    {
      $group: {
        _id: "$user",
        meters: {
          $push: {
            featureKey: "$featureKey",
            used: "$used",
            limitSnapshot: "$limitSnapshot",
            period: "$period",
          },
        },
      },
    },
    { $sort: { _id: 1 } },
  ];

  const [agg, countAgg] = await Promise.all([
    UsageMeterModel.aggregate([...pipeline, { $skip: skip }, { $limit: limit }]),
    UsageMeterModel.aggregate([...pipeline, { $count: "total" }]),
  ]);

  const userIds = agg.map((a: any) => a._id);
  const users = await UserModel.find({ _id: { $in: userIds } })
    .select("name email role")
    .lean();
  const userMap = new Map(users.map((u: any) => [String(u._id), u]));

  const data = agg.map((a: any) => ({
    user: (userMap.get(String(a._id)) as any) || { _id: String(a._id) },
    meters: a.meters,
  }));

  const total = countAgg[0]?.total || 0;
  return {
    data,
    total,
    page,
    limit,
    totalPages: Math.ceil(total / limit),
    period,
  };
}
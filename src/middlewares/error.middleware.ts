// src/middlewares/error.middleware.ts
import { Request, Response, NextFunction } from "express";
import { AppError } from "../utils/appError";
import logger from "../utils/logger";

export function errorHandler(
  err: any,
  req: Request,
  res: Response,
  next: NextFunction
) {
  // ⭐ Always log the real stack — dev and prod
  logger.error(
    `[${req.method} ${req.originalUrl}] ${err?.name || "Error"}: ${err?.message}\n${err?.stack || ""}`
  );

  if (err.name === "MongoServerSelectionError") {
    return res.status(503).json({ message: "Database unavailable" });
  }
  if (err.name === "CastError") {
    return res.status(400).json({ message: `Invalid ${err.path}: ${err.value}` });
  }

  const status = Number(err.statusCode) || 500;

  // ⭐ Deliberate AppErrors carry a message we WANT the client to see,
  //    even at status 500 (e.g. "STRIPE_SECRET_KEY not configured").
  const isOperational =
    err instanceof AppError ||
    err.isOperational === true ||
    (typeof err.statusCode === "number" && err.statusCode >= 400 && err.statusCode < 600);

  const message =
    isOperational
      ? err.message || "Request failed"
      : process.env.NODE_ENV === "production"
      ? "Internal server error"
      : err.message || "Internal server error"; // dev: show real message

  return res.status(status).json({ message });
}
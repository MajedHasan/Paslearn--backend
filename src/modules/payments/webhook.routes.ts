// import { Router, raw } from "express";
// import { webhookController } from "./webhook.controller";

// const router = Router();

// // Raw body needed for signature verification — must be mounted BEFORE express.json()
// router.post("/stripe", raw({ type: "application/json" }), webhookController.stripe);
// router.post("/paypal", raw({ type: "application/json" }), webhookController.paypal);

// export default router;



// src/modules/payments/webhook.routes.ts
import { Router, raw } from "express";
import { webhookController } from "./webhook.controller";
import { connectDB } from "../../lib/db";

const router = Router();

// ⭐ Webhooks are mounted BEFORE the /api connectDB middleware,
// so we must connect here or the handler throws "not connected".
const ensureDB = async (req: any, res: any, next: any) => {
  try {
    await connectDB();
    next();
  } catch (err) {
    next(err);
  }
};

// Raw body needed for signature verification — must be mounted BEFORE express.json()
router.post(
  "/stripe",
  ensureDB,
  raw({ type: "application/json" }),
  webhookController.stripe
);
router.post(
  "/paypal",
  ensureDB,
  raw({ type: "application/json" }),
  webhookController.paypal
);

export default router;
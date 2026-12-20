// src/modules/subscription/subscriptionEmail.service.ts
import { sendEmail } from "../../utils/email";
import UserModel from "../../models/user.model";

const APP_NAME = "Paslearn";
const FRONTEND_URL = process.env.FRONTEND_URL || "http://localhost:3000";

// ═══════════════════════════════════════════════════════════════
// Helpers
// ═══════════════════════════════════════════════════════════════

function money(n: number, currency = "USD"): string {
  try {
    return new Intl.NumberFormat("en-US", {
      style: "currency",
      currency,
      minimumFractionDigits: 2,
    }).format(n || 0);
  } catch {
    return `${currency} ${(n || 0).toFixed(2)}`;
  }
}

function fmtDate(d: Date | string | undefined | null): string {
  if (!d) return "—";
  return new Date(d).toLocaleDateString("en-US", {
    month: "long",
    day: "numeric",
    year: "numeric",
  });
}

interface PlanInfo {
  name: string;
  price: { amount: number; currency: string; billingCycle: string };
}

function getPlanInfo(sub: any): PlanInfo {
  if (sub?.planSnapshot) {
    return {
      name: sub.planSnapshot.name || "Your plan",
      price:
        sub.planSnapshot.price || { amount: 0, currency: "USD", billingCycle: "monthly" },
    };
  }
  if (sub?.plan && typeof sub.plan === "object") {
    return {
      name: sub.plan.name || "Your plan",
      price: sub.plan.price || { amount: 0, currency: "USD", billingCycle: "monthly" },
    };
  }
  return {
    name: "Your plan",
    price: { amount: 0, currency: "USD", billingCycle: "monthly" },
  };
}

async function getUserInfo(userId: string): Promise<{ name?: string; email?: string } | null> {
  try {
    const u: any = await UserModel.findById(userId).select("name email").lean();
    return u ? { name: u.name, email: u.email } : null;
  } catch {
    return null;
  }
}

function cycleLabel(c: string): string {
  return c === "monthly" ? "month" : c === "yearly" ? "year" : "lifetime";
}

// ═══════════════════════════════════════════════════════════════
// Shared HTML shell
// ═══════════════════════════════════════════════════════════════

function emailShell(params: {
  title: string;
  preheader: string;
  body: string;
  ctaText?: string;
  ctaUrl?: string;
  footerNote?: string;
}): string {
  const { title, preheader, body, ctaText, ctaUrl, footerNote } = params;
  return `<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>${title}</title>
  </head>
  <body style="margin:0;padding:0;background:#F8FAFC;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;">
    <div style="display:none;font-size:1px;color:#ffffff;line-height:1px;max-height:0;max-width:0;opacity:0;overflow:hidden;">${preheader}</div>
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#F8FAFC;padding:32px 16px;">
      <tr>
        <td align="center">
          <table role="presentation" width="100%" style="max-width:560px;background:#FFFFFF;border-radius:16px;overflow:hidden;box-shadow:0 4px 24px rgba(0,0,0,0.06);">
            <tr>
              <td style="background:linear-gradient(135deg,#0177FB,#0156C7);padding:24px 32px;">
                <span style="color:#FFFFFF;font-size:18px;font-weight:900;letter-spacing:-0.5px;">${APP_NAME}</span>
              </td>
            </tr>
            <tr>
              <td style="padding:32px;color:#0F172A;font-size:14px;line-height:1.6;">
                ${body}
                ${
                  ctaText && ctaUrl
                    ? `<table role="presentation" cellpadding="0" cellspacing="0" style="margin-top:24px;">
                        <tr>
                          <td style="border-radius:12px;background:linear-gradient(135deg,#0177FB,#0156C7);">
                            <a href="${ctaUrl}" style="display:inline-block;padding:14px 28px;color:#FFFFFF;font-weight:700;font-size:14px;text-decoration:none;border-radius:12px;">${ctaText}</a>
                          </td>
                        </tr>
                      </table>`
                    : ""
                }
              </td>
            </tr>
            <tr>
              <td style="padding:24px 32px;background:#F8FAFC;border-top:1px solid #E2E8F0;">
                <p style="margin:0;font-size:11px;color:#94A3B8;line-height:1.5;">
                  ${footerNote || "You received this email because you have a Paslearn account."}
                </p>
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>`;
}

function greeting(name?: string): string {
  return name ? `Hi ${name.split(" ")[0]},` : "Hi,";
}

// ═══════════════════════════════════════════════════════════════
// 1. Subscription receipt (first payment + renewals)
// ═══════════════════════════════════════════════════════════════

export async function sendSubscriptionReceiptEmail(
  sub: any,
  localInvoice: any
): Promise<void> {
  const user = await getUserInfo(String(sub.user));
  if (!user?.email) return;

  const plan = getPlanInfo(sub);
  const amount = Number(localInvoice.amountPaid || localInvoice.amount || 0);
  const currency = localInvoice.currency || "USD";
  const isRenewal = localInvoice.reason === "subscription_cycle";
  const isProration = localInvoice.reason === "subscription_update";
  const heading = isProration
    ? "Payment received"
    : isRenewal
    ? "Subscription renewed"
    : "Welcome to Paslearn";

  const subject = isProration
    ? `Receipt for your plan change — ${money(amount, currency)}`
    : isRenewal
    ? `Your Paslearn subscription renewed`
    : `Welcome to Paslearn — receipt for your subscription`;

  const body = `
    <p style="margin:0 0 16px;">${greeting(user.name)}</p>
    <h1 style="margin:0 0 8px;font-size:22px;font-weight:900;color:#0F172A;">${heading}</h1>
    <p style="margin:0 0 24px;color:#475569;">
      ${
        isRenewal
          ? "Your subscription has been automatically renewed. Here's your receipt."
          : isProration
          ? "Your plan change was successful. Here's your receipt."
          : `Thanks for subscribing to ${plan.name}. You now have full access to everything included in your plan.`
      }
    </p>

    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#F8FAFC;border-radius:12px;padding:20px;margin-bottom:24px;">
      <tr>
        <td style="padding:6px 0;color:#64748B;font-size:12px;">Plan</td>
        <td style="padding:6px 0;color:#0F172A;font-weight:700;text-align:right;">${plan.name}</td>
      </tr>
      <tr>
        <td style="padding:6px 0;color:#64748B;font-size:12px;">Amount charged</td>
        <td style="padding:6px 0;color:#0F172A;font-weight:700;text-align:right;">${money(amount, currency)}</td>
      </tr>
      <tr>
        <td style="padding:6px 0;color:#64748B;font-size:12px;">Period</td>
        <td style="padding:6px 0;color:#0F172A;font-weight:700;text-align:right;">${fmtDate(localInvoice.periodStart)} → ${fmtDate(localInvoice.periodEnd)}</td>
      </tr>
      <tr>
        <td style="padding:6px 0;color:#64748B;font-size:12px;">Invoice</td>
        <td style="padding:6px 0;color:#0F172A;font-weight:700;text-align:right;font-family:monospace;">${localInvoice.invoiceNumber || "—"}</td>
      </tr>
    </table>

    <p style="margin:0;color:#64748B;font-size:13px;">
      Next charge: <strong style="color:#0F172A;">${fmtDate(localInvoice.periodEnd)}</strong> — you can manage or cancel anytime from your billing page.
    </p>
  `;

  console.info(`[email] subscription receipt → ${user.email} (${localInvoice.invoiceNumber})`);

  await sendEmail({
    to: user.email,
    subject,
    text: `${greeting(user.name)}

${heading}

Plan:          ${plan.name}
Amount charged: ${money(amount, currency)}
Period:        ${fmtDate(localInvoice.periodStart)} → ${fmtDate(localInvoice.periodEnd)}
Invoice:       ${localInvoice.invoiceNumber || "—"}

Manage your subscription: ${FRONTEND_URL}/teacher/subscription
Download invoices: ${FRONTEND_URL}/teacher/subscription/invoices

— The ${APP_NAME} team`,
    html: emailShell({
      title: subject,
      preheader: `${money(amount, currency)} charged for ${plan.name}`,
      body,
      ctaText: "View billing",
      ctaUrl: `${FRONTEND_URL}/teacher/subscription`,
    }),
    tags: ["subscription", "receipt", isRenewal ? "renewal" : isProration ? "proration" : "welcome"],
  });
}

// ═══════════════════════════════════════════════════════════════
// 2. Payment failed (dunning)
// ═══════════════════════════════════════════════════════════════

export async function sendPaymentFailedEmail(sub: any): Promise<void> {
  const user = await getUserInfo(String(sub.user));
  if (!user?.email) return;

  const plan = getPlanInfo(sub);
  const amount = plan.price.amount;
  const currency = plan.price.currency;
  const graceEnd = sub.currentPeriodEnd
    ? new Date(sub.currentPeriodEnd)
    : new Date(Date.now() + 3 * 86_400_000);

  const subject = `Action required: payment failed for your Paslearn subscription`;

  const body = `
    <p style="margin:0 0 16px;">${greeting(user.name)}</p>
    <h1 style="margin:0 0 8px;font-size:22px;font-weight:900;color:#B54708;">Payment failed</h1>
    <p style="margin:0 0 24px;color:#475569;">
      We weren't able to charge your payment method for your
      <strong>${plan.name}</strong> subscription (${money(amount, currency)}/${cycleLabel(plan.price.billingCycle)}).
      This happens when a card expires, has insufficient funds, or is blocked by the bank.
    </p>

    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#FFF6E5;border:1px solid #FFE1C7;border-radius:12px;padding:20px;margin-bottom:24px;">
      <tr>
        <td style="padding:4px 0;color:#B54708;font-size:12px;font-weight:700;">What happens next</td>
      </tr>
      <tr>
        <td style="padding:8px 0 0;color:#7A3707;font-size:13px;line-height:1.6;">
          Your access continues until <strong>${fmtDate(graceEnd)}</strong>.
          Update your payment method before then to avoid losing access to your plan and any active addons.
        </td>
      </tr>
    </table>

    <p style="margin:0;color:#64748B;font-size:13px;">
      If you've already updated your card, you can ignore this email — we'll retry the charge automatically.
    </p>
  `;

  console.info(`[email] payment failed → ${user.email} (sub ${sub._id})`);

  await sendEmail({
    to: user.email,
    subject,
    text: `${greeting(user.name)}

Payment failed for your ${plan.name} subscription (${money(amount, currency)}).

We couldn't charge your card. Your access continues until ${fmtDate(graceEnd)}.

Update your payment method: ${FRONTEND_URL}/teacher/billing-payments

If you've already updated it, we'll retry automatically — you can ignore this email.

— The ${APP_NAME} team`,
    html: emailShell({
      title: subject,
      preheader: `Update your card to keep ${plan.name} access`,
      body,
      ctaText: "Update payment method",
      ctaUrl: `${FRONTEND_URL}/teacher/billing-payments`,
      footerNote:
        "If you believe this is an error, reply to this email and we'll help.",
    }),
    tags: ["subscription", "payment_failed", "dunning"],
  });
}

// ═══════════════════════════════════════════════════════════════
// 3. Subscription cancelled (scheduled at period end)
// ═══════════════════════════════════════════════════════════════

export async function sendSubscriptionCancelledEmail(sub: any): Promise<void> {
  const user = await getUserInfo(String(sub.user));
  if (!user?.email) return;

  const plan = getPlanInfo(sub);
  const endDate = sub.currentPeriodEnd || sub.endDate;

  const subject = `Your Paslearn subscription is ending`;

  const body = `
    <p style="margin:0 0 16px;">${greeting(user.name)}</p>
    <h1 style="margin:0 0 8px;font-size:22px;font-weight:900;color:#0F172A;">We're sorry to see you go</h1>
    <p style="margin:0 0 24px;color:#475569;">
      Your <strong>${plan.name}</strong> subscription is now scheduled to cancel.
      You'll keep full access until the end of your current billing period —
      <strong>${fmtDate(endDate)}</strong>.
    </p>

    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#F8FAFC;border-radius:12px;padding:20px;margin-bottom:24px;">
      <tr>
        <td style="padding:4px 0;color:#64748B;font-size:12px;">Access ends</td>
        <td style="padding:4px 0;color:#0F172A;font-weight:700;text-align:right;">${fmtDate(endDate)}</td>
      </tr>
      <tr>
        <td style="padding:4px 0;color:#64748B;font-size:12px;">Plan</td>
        <td style="padding:4px 0;color:#0F172A;font-weight:700;text-align:right;">${plan.name}</td>
      </tr>
    </table>

    <p style="margin:0 0 16px;color:#475569;">
      Changed your mind? You can undo the cancellation anytime before
      <strong>${fmtDate(endDate)}</strong> and your subscription will simply continue.
    </p>

    <p style="margin:0;color:#64748B;font-size:13px;">
      Any add-ons you've purchased will also expire at the same time. Your data stays safe — if you resubscribe later, your courses, students, and settings will still be here.
    </p>
  `;

  console.info(`[email] subscription cancelled → ${user.email} (sub ${sub._id})`);

  await sendEmail({
    to: user.email,
    subject,
    text: `${greeting(user.name)}

Your ${plan.name} subscription is scheduled to cancel on ${fmtDate(endDate)}.

You'll keep full access until then.

Changed your mind? Undo it here:
${FRONTEND_URL}/teacher/subscription

Note: any add-ons you've purchased will also expire at the same time. Your data stays safe — if you resubscribe later, everything will still be here.

— The ${APP_NAME} team`,
    html: emailShell({
      title: subject,
      preheader: `Access continues until ${fmtDate(endDate)}`,
      body,
      ctaText: "Keep my subscription",
      ctaUrl: `${FRONTEND_URL}/teacher/subscription`,
    }),
    tags: ["subscription", "cancelled"],
  });
}

// ═══════════════════════════════════════════════════════════════
// 4. Subscription expired (terminal state)
// ═══════════════════════════════════════════════════════════════

export async function sendSubscriptionExpiredEmail(sub: any): Promise<void> {
  const user = await getUserInfo(String(sub.user));
  if (!user?.email) return;

  const plan = getPlanInfo(sub);
  const reason = sub.expireReason || "period_ended_no_renewal";

  const reasonCopy: Record<string, string> = {
    trial_ended: "Your free trial ended and no payment method was added.",
    payment_failed: "We couldn't collect payment after several attempts.",
    canceled_by_user: "Your subscription ended as scheduled.",
    canceled_by_admin: "Your subscription was cancelled by an administrator.",
    refunded: "Your subscription was refunded and cancelled.",
    admin_expired: "Your subscription was ended by an administrator.",
    period_ended_no_renewal: "Your subscription ended as scheduled.",
  };

  const copy = reasonCopy[reason] || "Your subscription has ended.";

  const subject = `Your Paslearn subscription has ended`;

  const body = `
    <p style="margin:0 0 16px;">${greeting(user.name)}</p>
    <h1 style="margin:0 0 8px;font-size:22px;font-weight:900;color:#0F172A;">Your subscription has ended</h1>
    <p style="margin:0 0 24px;color:#475569;">
      ${copy}
    </p>

    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#F8FAFC;border-radius:12px;padding:20px;margin-bottom:24px;">
      <tr>
        <td style="padding:4px 0;color:#64748B;font-size:12px;">Plan</td>
        <td style="padding:4px 0;color:#0F172A;font-weight:700;text-align:right;">${plan.name}</td>
      </tr>
      <tr>
        <td style="padding:4px 0;color:#64748B;font-size:12px;">Ended on</td>
        <td style="padding:4px 0;color:#0F172A;font-weight:700;text-align:right;">${fmtDate(sub.expiredAt || new Date())}</td>
      </tr>
    </table>

    <p style="margin:0 0 16px;color:#475569;">
      <strong>Your data is safe.</strong> Courses, students, orders, and settings are all preserved.
      Resubscribe anytime to pick up right where you left off — nothing is deleted.
    </p>

    <p style="margin:0;color:#64748B;font-size:13px;">
      Any add-ons you had active are also expired. You'll need to re-purchase them if you resubscribe.
    </p>
  `;

  console.info(`[email] subscription expired → ${user.email} (reason: ${reason})`);

  await sendEmail({
    to: user.email,
    subject,
    text: `${greeting(user.name)}

Your ${plan.name} subscription has ended (${reason.replace(/_/g, " ")}).

Your data is safe — courses, students, and settings are all preserved.

Resubscribe anytime: ${FRONTEND_URL}/teacher/subscription/plans

Any add-ons you had active are also expired. You'll need to re-purchase them if you resubscribe.

— The ${APP_NAME} team`,
    html: emailShell({
      title: subject,
      preheader: "Your data is safe — resubscribe anytime",
      body,
      ctaText: "Resubscribe",
      ctaUrl: `${FRONTEND_URL}/teacher/subscription/plans`,
    }),
    tags: ["subscription", "expired", reason],
  });
}

// ═══════════════════════════════════════════════════════════════
// 5. Trial ending soon (3-day and 1-day reminders)
// ═══════════════════════════════════════════════════════════════

export async function sendTrialEndingEmail(
  sub: any,
  daysLeft: number
): Promise<void> {
  const user = await getUserInfo(String(sub.user));
  if (!user?.email) return;

  const plan = getPlanInfo(sub);
  const trialEnd = sub.trialEndsAt;

  const isFinal = daysLeft <= 1;
  const headline = isFinal
    ? "Your trial ends tomorrow"
    : `Your trial ends in ${daysLeft} days`;
  const subject = isFinal
    ? `Your Paslearn trial ends tomorrow`
    : `Your Paslearn trial ends in ${daysLeft} days`;

  const body = `
    <p style="margin:0 0 16px;">${greeting(user.name)}</p>
    <h1 style="margin:0 0 8px;font-size:22px;font-weight:900;color:${isFinal ? "#B54708" : "#0177FB"};">
      ${headline}
    </h1>
    <p style="margin:0 0 24px;color:#475569;">
      Your free trial of <strong>${plan.name}</strong> ends on
      <strong>${fmtDate(trialEnd)}</strong>.
      ${
        isFinal
          ? "Add a payment method today to keep access without interruption."
          : "Add a payment method now — we'll only charge you when the trial ends, and you can cancel anytime before then."
      }
    </p>

    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#F8FAFC;border-radius:12px;padding:20px;margin-bottom:24px;">
      <tr>
        <td style="padding:4px 0;color:#64748B;font-size:12px;">Plan after trial</td>
        <td style="padding:4px 0;color:#0F172A;font-weight:700;text-align:right;">${plan.name}</td>
      </tr>
      <tr>
        <td style="padding:4px 0;color:#64748B;font-size:12px;">Price</td>
        <td style="padding:4px 0;color:#0F172A;font-weight:700;text-align:right;">
          ${money(plan.price.amount, plan.price.currency)}/${cycleLabel(plan.price.billingCycle)}
        </td>
      </tr>
      <tr>
        <td style="padding:4px 0;color:#64748B;font-size:12px;">Trial ends</td>
        <td style="padding:4px 0;color:#0F172A;font-weight:700;text-align:right;">${fmtDate(trialEnd)}</td>
      </tr>
    </table>

    <p style="margin:0;color:#64748B;font-size:13px;">
      Not ready to commit? You can also change to a different plan or cancel before the trial ends — no charge either way.
    </p>
  `;

  console.info(`[email] trial ending (${daysLeft}d) → ${user.email} (sub ${sub._id})`);

  await sendEmail({
    to: user.email,
    subject,
    text: `${greeting(user.name)}

${headline} — ${fmtDate(trialEnd)}.

Plan after trial: ${plan.name}
Price:            ${money(plan.price.amount, plan.price.currency)}/${cycleLabel(plan.price.billingCycle)}

Add a payment method now to keep access, or change plan / cancel anytime before the trial ends.

Manage subscription: ${FRONTEND_URL}/teacher/subscription/plans

— The ${APP_NAME} team`,
    html: emailShell({
      title: subject,
      preheader: `Trial ends ${fmtDate(trialEnd)}`,
      body,
      ctaText: "Add payment method",
      ctaUrl: `${FRONTEND_URL}/teacher/subscription/plans`,
    }),
    tags: ["subscription", "trial_ending", `day_${daysLeft}`],
  });
}
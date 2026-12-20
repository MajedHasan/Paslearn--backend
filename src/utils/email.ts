// src/utils/email.ts
// Pluggable email transport. Dev mode logs to console.
// In prod, call registerEmailProvider({ name: "nodemailer", send: async (p) => {...} }) once at boot.

export interface EmailPayload {
  to: string;
  subject: string;
  html: string;
  text: string;
  tags?: string[];
}

export interface EmailProvider {
  name: string;
  send: (payload: EmailPayload) => Promise<void>;
}

// ═══════════════════════════════════════════════════════════════
// Default console provider (dev-safe, zero deps)
// ═══════════════════════════════════════════════════════════════

class ConsoleEmailProvider implements EmailProvider {
  name = "console";
  async send(payload: EmailPayload): Promise<void> {
    console.info(
      `\n═══════════════ 📧 EMAIL ═══════════════\n` +
        `To:      ${payload.to}\n` +
        `Subject: ${payload.subject}\n` +
        `Tags:    ${(payload.tags || []).join(", ") || "—"}\n` +
        `─────────────── TEXT ───────────────\n` +
        `${payload.text}\n` +
        `═══════════════════════════════════════\n`
    );
  }
}

let currentProvider: EmailProvider = new ConsoleEmailProvider();

export function registerEmailProvider(provider: EmailProvider): void {
  currentProvider = provider;
  console.info(`[email] provider switched to "${provider.name}"`);
}

// ═══════════════════════════════════════════════════════════════
// Legacy auth emails — signature unchanged for auth.service.ts
// ═══════════════════════════════════════════════════════════════

export async function sendVerificationEmail(to: string, token: string) {
  const link = `http://localhost:3000/api/auth/verify-email?token=${token}`;
  console.info(`VERIFICATION EMAIL -> to=${to} link=${link}`);
  void sendEmail({
    to,
    subject: "Verify your Paslearn email",
    html: `<p>Click to verify: <a href="${link}">${link}</a></p>`,
    text: `Click to verify your Paslearn email:\n\n${link}\n\nThis link expires in 24 hours.`,
    tags: ["auth", "verify"],
  });
  return { to, link };
}

export async function sendPasswordResetEmail(to: string, token: string) {
  const link = `http://localhost:3000/api/auth/reset-password?token=${token}`;
  console.info(`PASSWORD RESET EMAIL -> to=${to} link=${link}`);
  void sendEmail({
    to,
    subject: "Reset your Paslearn password",
    html: `<p>Click to reset: <a href="${link}">${link}</a></p>`,
    text: `Reset your Paslearn password:\n\n${link}\n\nThis link expires in 1 hour. If you didn't request this, you can ignore this email.`,
    tags: ["auth", "reset"],
  });
  return { to, link };
}

// ═══════════════════════════════════════════════════════════════
// Generic send — never throws, always logs failures
// ═══════════════════════════════════════════════════════════════

export async function sendEmail(payload: EmailPayload): Promise<void> {
  try {
    await currentProvider.send(payload);
  } catch (err: any) {
    console.error(
      `[email] send failed for "${payload.subject}" → ${payload.to}:`,
      err?.message
    );
  }
}
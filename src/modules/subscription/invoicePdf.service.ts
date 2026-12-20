// src/modules/subscription/invoicePdf.service.ts
import PDFDocument from "pdfkit";
import SubscriptionInvoiceModel from "./subscriptionInvoice.model";
import UserModel from "../../models/user.model";
import { AppError } from "../../utils/appError";

interface DrawOptions {
  colors: {
    primary: string;
    text: string;
    subtle: string;
    line: string;
  };
}

const COLORS = {
  primary: "#EB5017",
  text: "#0F172A",
  subtle: "#64748B",
  line: "#E2E8F0",
};

function money(amount: number, currency: string): string {
  try {
    return new Intl.NumberFormat("en-US", {
      style: "currency",
      currency,
      minimumFractionDigits: 2,
    }).format(amount);
  } catch {
    return `${currency} ${amount.toFixed(2)}`;
  }
}

function formatDate(d: Date): string {
  return new Date(d).toLocaleDateString("en-US", {
    year: "numeric",
    month: "short",
    day: "numeric",
  });
}

export async function generateInvoicePdf(params: {
  invoiceId: string;
  userId: string;
  isAdmin?: boolean;
}): Promise<{ buffer: Buffer; filename: string }> {
  const invoice: any = await SubscriptionInvoiceModel.findById(params.invoiceId).lean();
  if (!invoice) throw new AppError("Invoice not found", 404);
  if (!params.isAdmin && String(invoice.user) !== params.userId) {
    throw new AppError("Forbidden", 403);
  }

  const user: any = await UserModel.findById(invoice.user).lean();

  const doc = new PDFDocument({ size: "A4", margin: 50 });
  const chunks: Buffer[] = [];

  const done = new Promise<Buffer>((resolve, reject) => {
    doc.on("data", (c: Buffer) => chunks.push(c));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);
  });

  // ── Header ──────────────────────────────────────
  doc
    .rect(0, 0, doc.page.width, 100)
    .fill(COLORS.primary);

  doc
    .fillColor("#FFFFFF")
    .fontSize(24)
    .font("Helvetica-Bold")
    .text("Paslearn", 50, 35);

  doc
    .fontSize(10)
    .font("Helvetica")
    .fillColor("#FFFFFF")
    .text("Subscription Invoice", 50, 65);

  doc
    .fontSize(20)
    .font("Helvetica-Bold")
    .fillColor("#FFFFFF")
    .text("INVOICE", doc.page.width - 200, 40, { align: "right", width: 150 });

  // ── Meta block ──────────────────────────────────
  let y = 130;
  doc
    .fontSize(10)
    .font("Helvetica-Bold")
    .fillColor(COLORS.text)
    .text("Invoice #", 50, y);

  doc
    .font("Helvetica")
    .fillColor(COLORS.subtle)
    .text(invoice.invoiceNumber, 50, y + 15);

  doc
    .font("Helvetica-Bold")
    .fillColor(COLORS.text)
    .text("Date", 300, y);

  doc
    .font("Helvetica")
    .fillColor(COLORS.subtle)
    .text(formatDate(invoice.createdAt), 300, y + 15);

  doc
    .font("Helvetica-Bold")
    .fillColor(COLORS.text)
    .text("Status", 450, y);

  const statusColor =
    invoice.status === "paid" ? "#036B26" :
    invoice.status === "failed" ? "#9E0A05" :
    invoice.status === "refunded" ? "#5925DC" : "#B54708";

  doc
    .font("Helvetica-Bold")
    .fillColor(statusColor)
    .text(String(invoice.status).toUpperCase(), 450, y + 15);

  // ── Bill To ─────────────────────────────────────
  y = 200;
  doc
    .font("Helvetica-Bold")
    .fillColor(COLORS.text)
    .fontSize(11)
    .text("Bill To", 50, y);

  doc
    .font("Helvetica")
    .fillColor(COLORS.subtle)
    .fontSize(10)
    .text(user?.name || "—", 50, y + 20)
    .text(user?.email || "—", 50, y + 35);

  // ── Line items ──────────────────────────────────
  y = 290;

  doc
    .moveTo(50, y)
    .lineTo(doc.page.width - 50, y)
    .strokeColor(COLORS.line)
    .stroke();

  doc
    .font("Helvetica-Bold")
    .fillColor(COLORS.text)
    .fontSize(10)
    .text("Description", 50, y + 10)
    .text("Period", 300, y + 10)
    .text("Amount", 450, y + 10, { align: "right", width: 90 });

  y += 32;

  doc
    .font("Helvetica")
    .fillColor(COLORS.text)
    .fontSize(10)
    .text("Platform subscription", 50, y)
    .text(
      `${formatDate(invoice.periodStart)} – ${formatDate(invoice.periodEnd)}`,
      300,
      y
    )
    .text(money(invoice.amount, invoice.currency), 450, y, {
      align: "right",
      width: 90,
    });

  y += 25;

  if (invoice.amountPaid > 0 && invoice.amountPaid !== invoice.amount) {
    doc
      .font("Helvetica")
      .fillColor(COLORS.subtle)
      .text("Amount paid", 50, y)
      .text(money(invoice.amountPaid, invoice.currency), 450, y, {
        align: "right",
        width: 90,
      });
    y += 20;
  }

  doc
    .moveTo(50, y + 10)
    .lineTo(doc.page.width - 50, y + 10)
    .strokeColor(COLORS.line)
    .stroke();

  y += 20;

  // ── Total ───────────────────────────────────────
  doc
    .font("Helvetica-Bold")
    .fillColor(COLORS.text)
    .fontSize(12)
    .text("Total", 300, y)
    .text(money(invoice.amount, invoice.currency), 450, y, {
      align: "right",
      width: 90,
    });

  // ── Footer ──────────────────────────────────────
  y = doc.page.height - 100;

  doc
    .fontSize(8)
    .font("Helvetica")
    .fillColor(COLORS.subtle)
    .text(
      "Thank you for your business. Questions? Contact support@paslearn.com",
      50,
      y,
      { width: doc.page.width - 100, align: "center" }
    );

  doc
    .fontSize(7)
    .fillColor(COLORS.subtle)
    .text(
      `Invoice ${invoice.invoiceNumber} · Generated ${new Date().toISOString()}`,
      50,
      y + 20,
      { width: doc.page.width - 100, align: "center" }
    );

  doc.end();
  const buffer = await done;

  const filename = `invoice-${invoice.invoiceNumber}.pdf`;
  return { buffer, filename };
}
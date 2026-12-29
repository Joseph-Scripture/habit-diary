import nodemailer from "nodemailer";
import { logger } from "../config/logger.js";
import { hasSendlibertyConfig, sendEmailViaSendliberty } from "./sendliberty.js";

let _transporter = null;
let _transporterKey = null;

function cacheKey(env) {
  return env.SMTP_HOST
    ? [env.SMTP_HOST, env.SMTP_PORT, env.SMTP_USER || ""].join("|")
    : `ethereal:${env.NODE_ENV || "development"}`;
}

async function getTransporter(env) {
  const key = cacheKey(env);
  if (_transporter && _transporterKey === key) return _transporter;

  if (env.SMTP_HOST) {
    _transporter = nodemailer.createTransport({
      host: env.SMTP_HOST,
      port: env.SMTP_PORT,
      secure: env.SMTP_PORT === 465,
      auth: env.SMTP_USER ? { user: env.SMTP_USER, pass: env.SMTP_PASS } : undefined,
    });
    _transporterKey = key;
    return _transporter;
  }

  if (env.NODE_ENV === "production") {
    throw new Error("No email transport configured: set SL_API_KEY and SL_FROM (or SMTP_HOST).");
  }

  // Dev: Ethereal fake SMTP — preview URL logged to console.
  const testAccount = await nodemailer.createTestAccount();
  _transporter = nodemailer.createTransport({
    host: "smtp.ethereal.email",
    port: 587,
    auth: { user: testAccount.user, pass: testAccount.pass },
  });
  _transporterKey = key;
  logger.info("No email transport set. Using Ethereal test account", { user: testAccount.user });
  return _transporter;
}

export function formatTtl(seconds) {
  if (seconds % 86400 === 0) return `${seconds / 86400} day${seconds === 86400 ? "" : "s"}`;
  if (seconds % 3600 === 0) return `${seconds / 3600} hour${seconds === 3600 ? "" : "s"}`;
  if (seconds % 60 === 0) return `${seconds / 60} minute${seconds === 60 ? "" : "s"}`;
  return `${seconds} seconds`;
}

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

/**
 * Generic transactional email sender. Uses Sendliberty when SL_API_KEY and
 * SL_FROM are configured; otherwise falls back to SMTP (or Ethereal in dev).
 */
export async function sendEmail({
  env,
  to,
  subject,
  html,
  text,
  replyTo,
  cc,
  bcc,
  attachments,
  fetchImpl,
}) {
  const sendlibertyConfigured = hasSendlibertyConfig(env);
  if (!sendlibertyConfigured && (env?.SL_API_KEY || env?.SL_FROM)) {
    throw new Error("SL_API_KEY and SL_FROM must both be set to use Sendliberty.");
  }

  if (sendlibertyConfigured) {
    const result = await sendEmailViaSendliberty({
      env,
      to,
      subject,
      html,
      text,
      replyTo,
      cc,
      bcc,
      attachments,
      ...(fetchImpl ? { fetchImpl } : {}),
    });
    logger.info("Email sent via Sendliberty", {
      provider: result.provider,
      messageId: result.messageId,
    });
    return result;
  }

  const transporter = await getTransporter(env);
  const info = await transporter.sendMail({
    from: env.EMAIL_FROM || "Habit Diary <noreply@habitdiary.app>",
    to,
    subject,
    text,
    html,
    replyTo,
    cc,
    bcc,
    attachments,
  });
  const previewUrl = nodemailer.getTestMessageUrl(info);
  if (previewUrl) logger.info("Email preview available", { url: previewUrl });
  return info;
}

export function buildPasswordResetEmail(env, token) {
  const link = `${env.APP_URL}/reset-password?token=${encodeURIComponent(token)}`;
  const safeLink = escapeHtml(link);
  const ttl = formatTtl(env.PASSWORD_RESET_TTL_SECONDS);

  return {
    subject: "Reset your Habit Diary password",
    text: `Click the link below to reset your password. It expires in ${ttl}.\n\n${link}\n\nIf you didn't request this, ignore this email.`,
    html: `<p>Click the link below to reset your password. It expires in ${ttl}.</p><p><a href="${safeLink}">${safeLink}</a></p><p>If you didn't request this, ignore this email.</p>`,
  };
}

// Email links point at the web client (APP_URL); the client reads `token`
// from the query string and calls the API over POST.
export async function sendPasswordResetEmail({ env, to, token, fetchImpl }) {
  const { subject, text, html } = buildPasswordResetEmail(env, token);
  return sendEmail({ env, to, subject, text, html, fetchImpl });
}

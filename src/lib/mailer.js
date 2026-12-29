import nodemailer from "nodemailer";
import { logger } from "../config/logger.js";
import { hasSendlibertyConfig, sendEmailViaSendliberty } from "./sendliberty.js";

let _transporter = null;
let _transporterKey = null;

const FONT_STACK = "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif";
const COLORS = {
  page: "#f3f7f4",
  card: "#ffffff",
  border: "#dfeae3",
  text: "#1f2d26",
  muted: "#5d6f65",
  brand: "#2f6f55",
  soft: "#eef6f0",
  panel: "#f7faf8",
};
const P_STYLE = `margin:0 0 16px;font-size:16px;line-height:25px;color:${COLORS.text};`;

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

function baseAppUrl(env) {
  return String(env.APP_URL || "http://localhost:5173").replace(/\/+$/, "");
}

function cleanName(name) {
  return typeof name === "string" ? name.trim().slice(0, 80) : "";
}

function greetingFor(name) {
  const clean = cleanName(name);
  return clean ? `Hi ${clean},` : "Hi there,";
}

function formatUtcTime(value) {
  const date = value instanceof Date ? value : new Date(value ?? Date.now());
  const validDate = Number.isNaN(date.getTime()) ? new Date() : date;
  return `${validDate.toISOString().slice(0, 16).replace("T", " ")} UTC`;
}

function readableUserAgent(userAgent) {
  if (typeof userAgent !== "string" || !userAgent.trim()) return "Unknown device";
  const compact = userAgent.replace(/\s+/g, " ").trim();
  return compact.length > 180 ? `${compact.slice(0, 177)}...` : compact;
}

function renderEmailLayout({ title, previewText, heading, bodyHtml, footerHtml }) {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="x-apple-disable-message-reformatting">
  <meta name="color-scheme" content="light">
  <title>${escapeHtml(title)}</title>
  <style>
    @media only screen and (max-width: 620px) {
      .email-shell { padding: 16px 10px !important; }
      .email-card { border-radius: 14px !important; }
      .email-px { padding-left: 20px !important; padding-right: 20px !important; }
      .email-heading { font-size: 22px !important; line-height: 29px !important; }
      .email-btn { width: 100% !important; }
      .email-btn a { display: block !important; text-align: center !important; padding-left: 16px !important; padding-right: 16px !important; }
    }
  </style>
</head>
<body style="margin:0;padding:0;background-color:${COLORS.page};font-family:${FONT_STACK};color:${COLORS.text};-webkit-text-size-adjust:100%;-ms-text-size-adjust:100%;">
  <div style="display:none;max-height:0;overflow:hidden;opacity:0;mso-hide:all;">${escapeHtml(previewText || "")}</div>
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;background-color:${COLORS.page};">
    <tr>
      <td align="center" class="email-shell" style="padding:32px 16px;">
        <table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0" class="email-card" style="width:100%;max-width:600px;background-color:${COLORS.card};border:1px solid ${COLORS.border};border-radius:18px;overflow:hidden;">
          <tr>
            <td class="email-px" style="padding:24px 36px 18px;border-bottom:1px solid ${COLORS.border};">
              <div style="font-family:${FONT_STACK};font-size:18px;line-height:24px;font-weight:700;color:${COLORS.brand};letter-spacing:-0.01em;">Habit Diary</div>
              <div style="font-family:${FONT_STACK};font-size:12px;line-height:18px;color:${COLORS.muted};margin-top:2px;">Yearly direction, daily action.</div>
            </td>
          </tr>
          <tr>
            <td class="email-px" style="padding:28px 36px 32px;">
              <h1 class="email-heading" style="margin:0 0 18px;font-family:${FONT_STACK};font-size:24px;line-height:32px;font-weight:700;color:${COLORS.text};">${escapeHtml(heading)}</h1>
              ${bodyHtml}
            </td>
          </tr>
          <tr>
            <td class="email-px" style="padding:18px 36px 22px;background-color:${COLORS.soft};border-top:1px solid ${COLORS.border};">
              <p style="margin:0;font-family:${FONT_STACK};font-size:12.5px;line-height:19px;color:${COLORS.muted};">${footerHtml}</p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}

function renderButton(url, label) {
  const safeUrl = escapeHtml(url);
  return `<table role="presentation" cellpadding="0" cellspacing="0" border="0" class="email-btn" style="margin:24px 0 22px;">
    <tr>
      <td align="center" style="border-radius:10px;background-color:${COLORS.brand};">
        <a href="${safeUrl}" target="_blank" rel="noopener noreferrer" style="display:inline-block;padding:14px 26px;font-family:${FONT_STACK};font-size:16px;line-height:20px;font-weight:700;color:#ffffff;text-decoration:none;border-radius:10px;">${escapeHtml(label)}</a>
      </td>
    </tr>
  </table>`;
}

function renderLinkBox(url, intro) {
  const safeUrl = escapeHtml(url);
  return `<p style="margin:0 0 8px;font-size:14px;line-height:21px;color:${COLORS.muted};">${escapeHtml(intro)}</p>
  <div style="margin:0 0 18px;padding:12px 14px;background-color:${COLORS.panel};border:1px solid ${COLORS.border};border-radius:10px;word-break:break-word;overflow-wrap:anywhere;">
    <a href="${safeUrl}" target="_blank" rel="noopener noreferrer" style="font-family:${FONT_STACK};font-size:13px;line-height:20px;color:${COLORS.brand};text-decoration:underline;word-break:break-all;">${safeUrl}</a>
  </div>`;
}

function renderDetails(rows) {
  const htmlRows = rows
    .map(
      ([label, value]) =>
        `<tr><td style="padding:3px 14px 3px 0;font-size:14px;line-height:22px;color:${COLORS.muted};white-space:nowrap;vertical-align:top;">${escapeHtml(label)}</td><td style="padding:3px 0;font-size:14px;line-height:22px;color:${COLORS.text};word-break:break-word;">${escapeHtml(value)}</td></tr>`,
    )
    .join("");
  return `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="width:100%;margin:0 0 18px;background-color:${COLORS.panel};border:1px solid ${COLORS.border};border-radius:10px;">
    <tr>
      <td style="padding:14px 16px;">
        <table role="presentation" cellpadding="0" cellspacing="0" border="0" style="width:100%;">${htmlRows}</table>
      </td>
    </tr>
  </table>`;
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

export function buildPasswordResetEmail(env, token, user = {}) {
  const link = `${baseAppUrl(env)}/reset-password?token=${encodeURIComponent(token)}`;
  const ttl = formatTtl(env.PASSWORD_RESET_TTL_SECONDS);
  const greeting = greetingFor(user?.name);
  const subject = "Reset your Habit Diary password";
  const text = [
    greeting,
    "",
    "We received a request to reset the password for your Habit Diary account.",
    "",
    `Click the link below to choose a new password. This link expires in ${ttl} and can only be used once:`,
    link,
    "",
    "If the button doesn't work, copy and paste the link above into your browser.",
    "",
    "If you didn't request a password reset, you can safely ignore this email — your password won't change.",
    "",
    "— Habit Diary",
  ].join("\n");

  const bodyHtml = `<p style="${P_STYLE}">${escapeHtml(greeting)}</p>
    <p style="${P_STYLE}">We received a request to reset the password for your Habit Diary account.</p>
    <p style="${P_STYLE}">Click the button below to choose a new password. This link expires in <strong>${escapeHtml(ttl)}</strong> and can only be used once.</p>
    ${renderButton(link, "Reset password")}
    ${renderLinkBox(link, "If the button doesn't work, copy and paste this link into your browser:")}`;

  const html = renderEmailLayout({
    title: subject,
    previewText: `Reset your Habit Diary password. This link expires in ${ttl}.`,
    heading: "Reset your password",
    bodyHtml,
    footerHtml:
      "You received this email because a password reset was requested for your Habit Diary account. If you didn't request it, no action is needed and your password will stay the same.",
  });

  return { subject, text, html };
}

export function buildWelcomeEmail(env, user = {}) {
  const appUrl = baseAppUrl(env);
  const name = cleanName(user?.name);
  const greeting = greetingFor(name);
  const subject = "Welcome to Habit Diary";
  const text = [
    greeting,
    "",
    "Your Habit Diary account is ready. You can now plan your year, build habits that stick, and keep a private journal — all in one calm place.",
    "",
    "Open Habit Diary:",
    appUrl,
    "",
    "A few things you can do next:",
    "• Turn yearly goals into milestones and tasks",
    "• Track daily habits, streaks and monthly plans",
    "• Keep a private journal",
    "",
    "— Habit Diary",
  ].join("\n");

  const bodyHtml = `<p style="${P_STYLE}">${escapeHtml(greeting)}</p>
    <p style="${P_STYLE}">Your Habit Diary account is ready. You can now plan your year, build habits that stick, and keep a private journal — all in one calm place.</p>
    <p style="${P_STYLE}margin-bottom:10px;font-weight:600;">A few things you can do next:</p>
    <ul style="margin:0 0 4px;padding-left:22px;font-family:${FONT_STACK};font-size:16px;line-height:25px;color:${COLORS.text};">
      <li style="margin-bottom:6px;">Turn yearly goals into milestones and tasks</li>
      <li style="margin-bottom:6px;">Track daily habits, streaks and monthly plans</li>
      <li>Keep a private journal</li>
    </ul>
    ${renderButton(appUrl, "Open Habit Diary")}
    ${renderLinkBox(appUrl, "If the button doesn't work, copy and paste this link into your browser:")}`;

  const html = renderEmailLayout({
    title: subject,
    previewText: "Your Habit Diary account is ready — open the app to get started.",
    heading: name ? `Welcome to Habit Diary, ${name}!` : "Welcome to Habit Diary",
    bodyHtml,
    footerHtml:
      "You received this email because you created a Habit Diary account. If you didn't sign up, you can safely ignore this message.",
  });

  return { subject, text, html };
}

export function buildLoginNotificationEmail(env, user = {}) {
  const appUrl = baseAppUrl(env);
  const resetUrl = `${appUrl}/forgot-password`;
  const greeting = greetingFor(user?.name);
  const timeText = formatUtcTime(user?.time);
  const deviceText = readableUserAgent(user?.userAgent);
  const subject = "New sign-in to your Habit Diary account";
  const text = [
    greeting,
    "",
    "Your Habit Diary account was just used to sign in.",
    "",
    `When: ${timeText}`,
    `Device: ${deviceText}`,
    "",
    "If this was you, no action is needed.",
    `If you don't recognize this sign-in, reset your password right away: ${resetUrl}`,
    "",
    "— Habit Diary",
  ].join("\n");

  const bodyHtml = `<p style="${P_STYLE}">${escapeHtml(greeting)}</p>
    <p style="${P_STYLE}">Your Habit Diary account was just used to sign in.</p>
    ${renderDetails([
      ["When", timeText],
      ["Device", deviceText],
    ])}
    <p style="${P_STYLE}">If this was you, no action is needed.</p>
    <p style="${P_STYLE}">If you don't recognize this sign-in, reset your password right away to secure your account.</p>
    ${renderButton(resetUrl, "Reset your password")}
    ${renderLinkBox(resetUrl, "If the button doesn't work, copy and paste this link into your browser:")}`;

  const html = renderEmailLayout({
    title: subject,
    previewText: `New sign-in to your Habit Diary account from ${deviceText}.`,
    heading: "New sign-in to your account",
    bodyHtml,
    footerHtml:
      "You received this email because someone signed in to your Habit Diary account. For security, we notify you whenever a sign-in happens.",
  });

  return { subject, text, html };
}

// Email links point at the web client (APP_URL); the client reads `token`
// from the query string and calls the API over POST.
export async function sendPasswordResetEmail({ env, to, token, name, fetchImpl }) {
  const { subject, text, html } = buildPasswordResetEmail(env, token, { name });
  return sendEmail({ env, to, subject, text, html, fetchImpl });
}

export async function sendWelcomeEmail({ env, to, name, fetchImpl }) {
  const { subject, text, html } = buildWelcomeEmail(env, { name });
  return sendEmail({ env, to, subject, text, html, fetchImpl });
}

export async function sendLoginNotificationEmail({ env, to, name, userAgent, time, fetchImpl }) {
  const { subject, text, html } = buildLoginNotificationEmail(env, { name, userAgent, time });
  return sendEmail({ env, to, subject, text, html, fetchImpl });
}

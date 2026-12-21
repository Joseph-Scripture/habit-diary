import nodemailer from "nodemailer";
import { logger } from "../config/logger.js";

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
    throw new Error("SMTP_HOST is not configured");
  }

  // Dev: Ethereal fake SMTP — preview URL logged to console.
  const testAccount = await nodemailer.createTestAccount();
  _transporter = nodemailer.createTransport({
    host: "smtp.ethereal.email",
    port: 587,
    auth: { user: testAccount.user, pass: testAccount.pass },
  });
  _transporterKey = key;
  logger.info("No SMTP_HOST set. Using Ethereal test account", { user: testAccount.user });
  return _transporter;
}

export function formatTtl(seconds) {
  if (seconds % 86400 === 0) return `${seconds / 86400} day${seconds === 86400 ? "" : "s"}`;
  if (seconds % 3600 === 0) return `${seconds / 3600} hour${seconds === 3600 ? "" : "s"}`;
  if (seconds % 60 === 0) return `${seconds / 60} minute${seconds === 60 ? "" : "s"}`;
  return `${seconds} seconds`;
}

function linkFor(env, path, token) {
  return `${env.APP_URL}${path}?token=${encodeURIComponent(token)}`;
}

async function sendMail(env, message) {
  const transporter = await getTransporter(env);
  const info = await transporter.sendMail({ from: env.EMAIL_FROM, ...message });
  const previewUrl = nodemailer.getTestMessageUrl(info);
  if (previewUrl) logger.info("Email preview available", { url: previewUrl });
  return info;
}

// Email links point at the web client (APP_URL); the client reads `token`
// from the query string and calls the API over POST.

export async function sendVerificationEmail({ env, to, token }) {
  const link = linkFor(env, "/verify-email", token);
  const ttl = formatTtl(env.EMAIL_VERIFY_TTL_SECONDS);

  await sendMail(env, {
    to,
    subject: "Verify your Habit Diary email",
    text: `Click the link below to verify your email address. It expires in ${ttl}.\n\n${link}`,
    html: `<p>Click the link below to verify your email address. It expires in ${ttl}.</p><p><a href="${link}">${link}</a></p>`,
  });
}

export async function sendPasswordResetEmail({ env, to, token }) {
  const link = linkFor(env, "/reset-password", token);
  const ttl = formatTtl(env.PASSWORD_RESET_TTL_SECONDS);

  await sendMail(env, {
    to,
    subject: "Reset your Habit Diary password",
    text: `Click the link below to reset your password. It expires in ${ttl}.\n\n${link}\n\nIf you didn't request this, ignore this email.`,
    html: `<p>Click the link below to reset your password. It expires in ${ttl}.</p><p><a href="${link}">${link}</a></p><p>If you didn't request this, ignore this email.</p>`,
  });
}

export async function sendAccountExistsEmail({ env, to }) {
  const link = `${env.APP_URL}/forgot-password`;

  await sendMail(env, {
    to,
    subject: "Someone tried to sign up for Habit Diary",
    text: `Someone tried to create a Habit Diary account with this email address.\n\nIf this was you, sign in instead, or reset your password: ${link}\n\nIf this wasn't you, you can ignore this email.`,
    html: `<p>Someone tried to create a Habit Diary account with this email address.</p><p>If this was you, sign in instead, or <a href="${link}">reset your password</a>.</p><p>If this wasn't you, you can ignore this email.</p>`,
  });
}

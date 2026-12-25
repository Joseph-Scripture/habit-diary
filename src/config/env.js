import { config as loadDotenv } from "dotenv";

loadDotenv({ quiet: true });

const NODE_ENVS = new Set(["development", "test", "production"]);

function isHttpUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}

/**
 * Read and validate the environment at startup.
 * Throws a descriptive error listing every missing/invalid value.
 * Values themselves are never printed.
 */
export function loadEnv() {
  const errors = [];
  const raw = process.env;

  const nodeEnv = raw.NODE_ENV || "development";
  if (!NODE_ENVS.has(nodeEnv)) {
    errors.push(`NODE_ENV must be one of: ${[...NODE_ENVS].join(", ")}`);
  }

  // ── Database ──────────────────────────────────────────────────────────────
  const databaseUrl = raw.DATABASE_URL;
  if (!databaseUrl) {
    errors.push("DATABASE_URL is required");
  } else {
    try {
      const u = new URL(databaseUrl);
      if (u.protocol !== "postgres:" && u.protocol !== "postgresql:") {
        errors.push("DATABASE_URL must use the postgres:// or postgresql:// scheme");
      }
    } catch {
      errors.push("DATABASE_URL is not a valid URL");
    }
  }

  const readInt = (name, defaultValue, { min, max } = {}) => {
    const value = raw[name];
    if (value === undefined || value === "") return defaultValue;
    if (!/^\d+$/.test(String(value).trim())) {
      errors.push(`${name} must be an integer`);
      return defaultValue;
    }
    const parsed = Number.parseInt(value, 10);
    if (min !== undefined && max !== undefined && (parsed < min || parsed > max)) {
      errors.push(`${name} must be between ${min} and ${max}`);
      return defaultValue;
    }
    if (min !== undefined && parsed < min) {
      errors.push(`${name} must be at least ${min}`);
      return defaultValue;
    }
    if (max !== undefined && parsed > max) {
      errors.push(`${name} must be at most ${max}`);
      return defaultValue;
    }
    return parsed;
  };

  const parseBool = (name, defaultValue) => {
    const value = raw[name];
    if (value === undefined || value === "") return defaultValue;
    const normalised = String(value).trim().toLowerCase();
    if (["true", "1", "yes"].includes(normalised)) return true;
    if (["false", "0", "no"].includes(normalised)) return false;
    errors.push(`${name} must be true or false`);
    return defaultValue;
  };

  // ── HTTP / CORS ───────────────────────────────────────────────────────────
  const docsEnabled = parseBool("DOCS_ENABLED", true);
  const rawCors = raw.CORS_ORIGINS ?? (nodeEnv === "production" ? "" : "http://localhost:5173");
  const corsOrigins = rawCors
    .split(",")
    .map((o) => o.trim().replace(/\/+$/, ""))
    .filter(Boolean);

  if (nodeEnv === "production" && corsOrigins.length === 0) {
    errors.push("CORS_ORIGINS is required in production");
  }
  for (const origin of corsOrigins) {
    if (!isHttpUrl(origin) || new URL(origin).origin !== origin) {
      errors.push(`CORS_ORIGINS contains an invalid origin: ${origin}`);
    }
  }

  const appUrl = (raw.APP_URL || "http://localhost:5173").trim().replace(/\/+$/, "");
  if (!isHttpUrl(appUrl)) {
    errors.push("APP_URL must be a valid http:// or https:// URL");
  }

  // ── Sessions / tokens ─────────────────────────────────────────────────────
  const sessionLifetime = readInt("SESSION_LIFETIME_SECONDS", 30 * 24 * 60 * 60, { min: 60 });
  const resetTtl = readInt("PASSWORD_RESET_TTL_SECONDS", 60 * 60, { min: 60 });
  const cleanupInterval = readInt("CLEANUP_INTERVAL_SECONDS", 24 * 60 * 60, { min: 60 });
  const aiRequestRetentionDays = readInt("AI_REQUEST_RETENTION_DAYS", 180, { min: 35 });
  const aiRequestPurgeBatchSize = readInt("AI_REQUEST_PURGE_BATCH_SIZE", 1000, { min: 1, max: 10000 });

  // ── SMTP ──────────────────────────────────────────────────────────────────
  const smtpHost = raw.SMTP_HOST || null;
  const smtpPort = readInt("SMTP_PORT", 587, { min: 1, max: 65535 });
  const smtpUser = raw.SMTP_USER || null;
  const smtpPass = raw.SMTP_PASS || null;

  if (smtpUser && !smtpPass) {
    errors.push("SMTP_PASS is required when SMTP_USER is set");
  }
  if (nodeEnv === "production" && !smtpHost) {
    errors.push("SMTP_HOST is required in production");
  }

  if (errors.length > 0) {
    throw new Error("Invalid environment configuration:\n" + errors.map((e) => `  - ${e}`).join("\n"));
  }

  return {
    NODE_ENV: nodeEnv,
    HOST: raw.HOST || "0.0.0.0",
    PORT: readInt("PORT", 3000, { min: 1, max: 65535 }),
    DOCS_ENABLED: docsEnabled,
    TRUST_PROXY: readInt("TRUST_PROXY", 0, { min: 0, max: 10 }),
    DATABASE_URL: databaseUrl,
    DATABASE_URL_POOLED: raw.DATABASE_URL_POOLED || databaseUrl,
    SESSION_LIFETIME_SECONDS: sessionLifetime,
    PASSWORD_RESET_TTL_SECONDS: resetTtl,
    CLEANUP_INTERVAL_SECONDS: cleanupInterval,
    AI_REQUEST_RETENTION_DAYS: aiRequestRetentionDays,
    AI_REQUEST_PURGE_BATCH_SIZE: aiRequestPurgeBatchSize,
    CORS_ORIGINS: corsOrigins,
    SMTP_HOST: smtpHost,
    SMTP_PORT: smtpPort,
    SMTP_USER: smtpUser,
    SMTP_PASS: smtpPass,
    EMAIL_FROM: raw.EMAIL_FROM || "Habit Diary <noreply@habitdiary.app>",
    APP_URL: appUrl,
  };
}

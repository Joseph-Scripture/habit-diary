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

  const readNumber = (name, defaultValue, { min, max } = {}) => {
    const value = raw[name];
    if (value === undefined || value === "") return defaultValue;
    const text = String(value).trim();
    if (!/^\d+(\.\d+)?$/.test(text)) {
      errors.push(`${name} must be a non-negative number`);
      return defaultValue;
    }
    const parsed = Number(text);
    if (!Number.isFinite(parsed)) {
      errors.push(`${name} must be a number`);
      return defaultValue;
    }
    if ((min !== undefined && parsed < min) || (max !== undefined && parsed > max)) {
      const bounds = min !== undefined && max !== undefined
        ? `between ${min} and ${max}`
        : min !== undefined ? `at least ${min}` : `at most ${max}`;
      errors.push(`${name} must be ${bounds}`);
      return defaultValue;
    }
    return parsed;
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
  const requestMetricsRetentionDays = readInt("REQUEST_METRICS_RETENTION_DAYS", 30, { min: 1, max: 365 });
  const requestMetricsFlushSeconds = readInt("REQUEST_METRICS_FLUSH_SECONDS", 5, { min: 1, max: 60 });

  // ── AI planning assistant (optional; kill switch disables it) ─────────────
  const aiEnabled = parseBool("AI_ENABLED", false);
  const aiProvider = String(raw.AI_PROVIDER || "groq").trim().toLowerCase();
  if (!["groq", "openai-compatible", "ollama"].includes(aiProvider)) {
    errors.push("AI_PROVIDER must be one of: groq, openai-compatible, ollama");
  }
  const defaultAiBaseUrl = aiProvider === "ollama"
    ? "http://localhost:11434/v1"
    : "https://api.groq.com/openai/v1";
  const aiBaseUrl = String(raw.AI_BASE_URL || defaultAiBaseUrl).trim().replace(/\/+$/, "");
  if (!isHttpUrl(aiBaseUrl)) {
    errors.push("AI_BASE_URL must be a valid http:// or https:// URL");
  }
  const aiApiKey = raw.AI_API_KEY || null;
  if (aiEnabled && aiProvider !== "ollama" && !aiApiKey) {
    errors.push("AI_API_KEY is required when AI_ENABLED is true");
  }
  const aiModel = String(raw.AI_MODEL || "openai/gpt-oss-20b").trim();
  if (aiModel.length === 0 || aiModel.length > 200) {
    errors.push("AI_MODEL must be between 1 and 200 characters");
  }
  const aiTimeoutMs = readInt("AI_TIMEOUT_MS", 30_000, { min: 1000, max: 120_000 });
  const aiUserLimitPerMinute = readInt("AI_USER_LIMIT_PER_MINUTE", 5, { min: 1, max: 1000 });
  const aiUserLimitPerDay = readInt("AI_USER_LIMIT_PER_DAY", 20, { min: 1, max: 10_000 });
  const aiDailyBudgetUsd = readNumber("AI_DAILY_BUDGET_USD", 1, { min: 0.01, max: 100_000 });
  const aiMonthlyBudgetUsd = readNumber("AI_MONTHLY_BUDGET_USD", 10, { min: 0.01, max: 1_000_000 });
  const aiPriceInputPerMillion = readNumber("AI_PRICE_INPUT_PER_MILLION", 0, { min: 0 });
  const aiPriceOutputPerMillion = readNumber("AI_PRICE_OUTPUT_PER_MILLION", 0, { min: 0 });
  const aiMaxInputChars = readInt("AI_MAX_INPUT_CHARS", 4000, { min: 100, max: 100_000 });
  const aiMaxOutputTokens = readInt("AI_MAX_OUTPUT_TOKENS", 1024, { min: 64, max: 8192 });
  // In-memory HTTP edge limits layered on top of the persisted per-user quotas
  // above (complements AiService's minute/day caps and global spend guard).
  const aiHttpGlobalLimitPerMinute = readInt("AI_HTTP_GLOBAL_LIMIT_PER_MINUTE", 60, { min: 1, max: 1_000_000 });
  const aiHttpGlobalLimitPerDay = readInt("AI_HTTP_GLOBAL_LIMIT_PER_DAY", 300, { min: 1, max: 1_000_000 });
  const aiHttpIpLimitPerMinute = readInt("AI_HTTP_IP_LIMIT_PER_MINUTE", 20, { min: 1, max: 1_000_000 });
  const aiHttpIpLimitPerDay = readInt("AI_HTTP_IP_LIMIT_PER_DAY", 100, { min: 1, max: 1_000_000 });
  const aiHttpUserLimitPerMinute = readInt("AI_HTTP_USER_LIMIT_PER_MINUTE", 12, { min: 1, max: 1_000_000 });
  const aiHttpUserLimitPerDay = readInt("AI_HTTP_USER_LIMIT_PER_DAY", 30, { min: 1, max: 1_000_000 });

  // In-memory email-trigger caps protect the Sendliberty quota across endpoints.
  const emailHttpGlobalLimitPerMinute = readInt("EMAIL_HTTP_GLOBAL_LIMIT_PER_MINUTE", 20, { min: 1, max: 1_000_000 });
  const emailHttpGlobalLimitPerDay = readInt("EMAIL_HTTP_GLOBAL_LIMIT_PER_DAY", 150, { min: 1, max: 1_000_000 });
  const emailHttpGlobalLimitPerMonth = readInt("EMAIL_HTTP_GLOBAL_LIMIT_PER_MONTH", 3000, { min: 1, max: 10_000_000 });
  const emailHttpIpLimitPerHour = readInt("EMAIL_HTTP_IP_LIMIT_PER_HOUR", 25, { min: 1, max: 1_000_000 });

  // ── Web Push notifications (optional; disabled by default) ────────────────
  const pushEnabled = parseBool("PUSH_ENABLED", false);
  const vapidPublicKey = raw.VAPID_PUBLIC_KEY ? String(raw.VAPID_PUBLIC_KEY).trim() : null;
  const vapidPrivateKey = raw.VAPID_PRIVATE_KEY ? String(raw.VAPID_PRIVATE_KEY).trim() : null;
  const vapidSubject = raw.VAPID_SUBJECT ? String(raw.VAPID_SUBJECT).trim() : null;
  const pushDispatchIntervalSeconds = readInt("PUSH_DISPATCH_INTERVAL_SECONDS", 60, { min: 10, max: 3600 });
  const pushDispatchWindowSeconds = readInt("PUSH_DISPATCH_WINDOW_SECONDS", 90, { min: 30, max: 900 });

  if (pushEnabled) {
    if (!vapidPublicKey) errors.push("VAPID_PUBLIC_KEY is required when PUSH_ENABLED is true");
    if (!vapidPrivateKey) errors.push("VAPID_PRIVATE_KEY is required when PUSH_ENABLED is true");
    if (!vapidSubject) {
      errors.push("VAPID_SUBJECT is required when PUSH_ENABLED is true");
    } else if (!/^mailto:[^\s@]+@[^\s@]+$/.test(vapidSubject) && !isHttpUrl(vapidSubject)) {
      errors.push("VAPID_SUBJECT must be a mailto: address or an http(s) URL");
    }
  }

  // ── Transactional email: Sendliberty (primary) + SMTP (optional fallback) ─
  const slApiKey = String(raw.SL_API_KEY || "").trim() || null;
  const slFrom = String(raw.SL_FROM || "").trim() || null;
  if (Boolean(slApiKey) !== Boolean(slFrom)) {
    errors.push("SL_API_KEY and SL_FROM must be set together");
  }

  const smtpHost = raw.SMTP_HOST || null;
  const smtpPort = readInt("SMTP_PORT", 587, { min: 1, max: 65535 });
  const smtpUser = raw.SMTP_USER || null;
  const smtpPass = raw.SMTP_PASS || null;

  if (smtpUser && !smtpPass) {
    errors.push("SMTP_PASS is required when SMTP_USER is set");
  }
  if (nodeEnv === "production" && !smtpHost && !(slApiKey && slFrom)) {
    errors.push("Either SL_API_KEY and SL_FROM, or SMTP_HOST, is required in production");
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
    REQUEST_METRICS_RETENTION_DAYS: requestMetricsRetentionDays,
    REQUEST_METRICS_FLUSH_SECONDS: requestMetricsFlushSeconds,
    AI_ENABLED: aiEnabled,
    AI_PROVIDER: aiProvider,
    AI_BASE_URL: aiBaseUrl,
    AI_API_KEY: aiApiKey,
    AI_MODEL: aiModel,
    AI_TIMEOUT_MS: aiTimeoutMs,
    AI_USER_LIMIT_PER_MINUTE: aiUserLimitPerMinute,
    AI_USER_LIMIT_PER_DAY: aiUserLimitPerDay,
    AI_DAILY_BUDGET_USD: aiDailyBudgetUsd,
    AI_MONTHLY_BUDGET_USD: aiMonthlyBudgetUsd,
    AI_PRICE_INPUT_PER_MILLION: aiPriceInputPerMillion,
    AI_PRICE_OUTPUT_PER_MILLION: aiPriceOutputPerMillion,
    AI_MAX_INPUT_CHARS: aiMaxInputChars,
    AI_MAX_OUTPUT_TOKENS: aiMaxOutputTokens,
    AI_HTTP_GLOBAL_LIMIT_PER_MINUTE: aiHttpGlobalLimitPerMinute,
    AI_HTTP_GLOBAL_LIMIT_PER_DAY: aiHttpGlobalLimitPerDay,
    AI_HTTP_IP_LIMIT_PER_MINUTE: aiHttpIpLimitPerMinute,
    AI_HTTP_IP_LIMIT_PER_DAY: aiHttpIpLimitPerDay,
    AI_HTTP_USER_LIMIT_PER_MINUTE: aiHttpUserLimitPerMinute,
    AI_HTTP_USER_LIMIT_PER_DAY: aiHttpUserLimitPerDay,
    EMAIL_HTTP_GLOBAL_LIMIT_PER_MINUTE: emailHttpGlobalLimitPerMinute,
    EMAIL_HTTP_GLOBAL_LIMIT_PER_DAY: emailHttpGlobalLimitPerDay,
    EMAIL_HTTP_GLOBAL_LIMIT_PER_MONTH: emailHttpGlobalLimitPerMonth,
    EMAIL_HTTP_IP_LIMIT_PER_HOUR: emailHttpIpLimitPerHour,
    CORS_ORIGINS: corsOrigins,
    PUSH_ENABLED: pushEnabled,
    VAPID_PUBLIC_KEY: vapidPublicKey,
    VAPID_PRIVATE_KEY: vapidPrivateKey,
    VAPID_SUBJECT: vapidSubject,
    PUSH_DISPATCH_INTERVAL_SECONDS: pushDispatchIntervalSeconds,
    PUSH_DISPATCH_WINDOW_SECONDS: pushDispatchWindowSeconds,
    SL_API_KEY: slApiKey,
    SL_FROM: slFrom,
    SMTP_HOST: smtpHost,
    SMTP_PORT: smtpPort,
    SMTP_USER: smtpUser,
    SMTP_PASS: smtpPass,
    EMAIL_FROM: raw.EMAIL_FROM || "Habit Diary <noreply@habitdiary.app>",
    APP_URL: appUrl,
  };
}

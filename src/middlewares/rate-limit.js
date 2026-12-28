import { rateLimit, ipKeyGenerator } from "express-rate-limit";

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const WRITE_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

function configuredLimit(env, name, fallback) {
  const raw = env?.[name];
  if (raw === undefined || raw === null || raw === "") return fallback;
  const value = Number(raw);
  return Number.isInteger(value) && value > 0 ? value : fallback;
}

function makeLimiter({
  windowMs,
  limit,
  message,
  code = "rate_limited",
  details,
  keyGenerator,
  skipSuccessfulRequests = false,
  identifier,
}) {
  return rateLimit({
    windowMs,
    limit,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    skipSuccessfulRequests,
    ...(identifier ? { identifier } : {}),
    ...(keyGenerator ? { keyGenerator } : {}),
    handler: (req, res, _next, options) => {
      const resetTime = req.rateLimit?.resetTime;
      const retryAfter = resetTime instanceof Date
        ? Math.max(1, Math.ceil((resetTime.getTime() - Date.now()) / 1000))
        : Math.max(1, Math.ceil(options.windowMs / 1000));
      res.setHeader("Retry-After", String(retryAfter));
      res.status(options.statusCode).json({
        error: {
          code,
          message: message || "Too many requests. Please try again later.",
          ...(details ? { details } : {}),
        },
      });
    },
  });
}

function loginKey(req) {
  const email = typeof req.body?.email === "string"
    ? req.body.email.trim().toLowerCase().slice(0, 254)
    : "";
  return `${ipKeyGenerator(req.ip)}:${email}`;
}

function userKey(prefix) {
  return (req) => (
    req.user?.id
      ? `${prefix}:user:${req.user.id}`
      : `${prefix}:ip:${ipKeyGenerator(req.ip)}`
  );
}

function aiErrorDetails(window) {
  return { window };
}

/**
 * HTTP rate limits for every endpoint. Limits are per client IP unless noted;
 * authenticated account limits are added after the session is verified. AI
 * routes have layered per-user, per-IP and global ceilings in addition to the
 * persisted per-user quotas and global spend caps in AiService.
 */
export function createRateLimiters(env = {}) {
  const aiGlobalMinute = configuredLimit(env, "AI_HTTP_GLOBAL_LIMIT_PER_MINUTE", 60);
  const aiGlobalDay = configuredLimit(env, "AI_HTTP_GLOBAL_LIMIT_PER_DAY", 300);
  const aiIpMinute = configuredLimit(env, "AI_HTTP_IP_LIMIT_PER_MINUTE", 20);
  const aiIpDay = configuredLimit(env, "AI_HTTP_IP_LIMIT_PER_DAY", 100);
  const aiUserMinute = configuredLimit(env, "AI_HTTP_USER_LIMIT_PER_MINUTE", 12);
  const aiUserDay = configuredLimit(env, "AI_HTTP_USER_LIMIT_PER_DAY", 30);

  return {
    // Fallback ceiling for every route, including docs, health checks and 404s.
    global: makeLimiter({
      windowMs: 15 * MINUTE,
      limit: 600,
      identifier: "global",
      message: "Too many requests. Please try again later.",
    }),
    // Public documentation pages.
    docs: makeLimiter({
      windowMs: MINUTE,
      limit: 60,
      identifier: "docs",
      message: "Too many documentation requests. Please try again later.",
    }),
    // General ceiling for everything under /v1 (per IP).
    api: makeLimiter({
      windowMs: 15 * MINUTE,
      limit: 300,
      identifier: "api",
      message: "Too many requests. Please try again later.",
    }),
    // Per-account ceiling across all authenticated endpoints.
    authenticated: makeLimiter({
      windowMs: 15 * MINUTE,
      limit: 300,
      identifier: "account",
      keyGenerator: userKey("account"),
      message: "Too many requests. Please try again later.",
    }),
    // Per-account ceiling for state-changing requests.
    authenticatedWrite: makeLimiter({
      windowMs: 15 * MINUTE,
      limit: 120,
      identifier: "account-write",
      keyGenerator: userKey("write"),
      message: "Too many changes. Please try again later.",
    }),
    // Aggregate ceiling for all auth endpoints (per IP).
    auth: makeLimiter({
      windowMs: 15 * MINUTE,
      limit: 30,
      identifier: "auth",
      message: "Too many authentication requests. Please try again later.",
    }),
    // Only failed sign-ins count, keyed per IP + email.
    login: makeLimiter({
      windowMs: 15 * MINUTE,
      limit: 10,
      identifier: "auth-login",
      keyGenerator: loginKey,
      skipSuccessfulRequests: true,
      message: "Too many sign-in attempts. Please try again later.",
    }),
    register: makeLimiter({
      windowMs: HOUR,
      limit: 10,
      identifier: "auth-register",
      message: "Too many registration attempts. Please try again later.",
    }),
    forgotPassword: makeLimiter({
      windowMs: 15 * MINUTE,
      limit: 5,
      identifier: "auth-forgot-password",
      message: "Too many password reset requests. Please try again later.",
    }),
    resetPassword: makeLimiter({
      windowMs: 15 * MINUTE,
      limit: 10,
      identifier: "auth-reset-password",
      message: "Too many password reset attempts. Please try again later.",
    }),
    accountDelete: makeLimiter({
      windowMs: HOUR,
      limit: 5,
      identifier: "account-delete",
      keyGenerator: userKey("account-delete"),
      message: "Too many account deletion attempts. Please try again later.",
    }),
    // Expensive or abuse-prone endpoints get their own stricter account quotas.
    export: makeLimiter({
      windowMs: HOUR,
      limit: 10,
      identifier: "export",
      keyGenerator: userKey("export"),
      message: "Too many export requests. Please try again later.",
    }),
    notifications: makeLimiter({
      windowMs: 15 * MINUTE,
      limit: 60,
      identifier: "notifications",
      keyGenerator: userKey("notifications"),
      message: "Too many notification updates. Please try again later.",
    }),
    pushSubscriptions: makeLimiter({
      windowMs: HOUR,
      limit: 30,
      identifier: "push-subscriptions",
      keyGenerator: userKey("push-subscriptions"),
      message: "Too many push subscription changes. Please try again later.",
    }),
    health: makeLimiter({
      windowMs: MINUTE,
      limit: 120,
      identifier: "health",
      message: "Too many health checks. Please try again later.",
    }),

    // ── AI assistant edge limits (strict, layered, in addition to AiService) ──
    aiGlobalMinute: makeLimiter({
      windowMs: MINUTE,
      limit: aiGlobalMinute,
      identifier: "ai-global-minute",
      keyGenerator: () => "ai:global",
      code: "ai_rate_limited",
      details: aiErrorDetails("minute"),
      message: "Too many AI suggestion requests. Please try again later.",
    }),
    aiGlobalDay: makeLimiter({
      windowMs: DAY,
      limit: aiGlobalDay,
      identifier: "ai-global-day",
      keyGenerator: () => "ai:global",
      code: "ai_rate_limited",
      details: aiErrorDetails("day"),
      message: "Too many AI suggestion requests. Please try again later.",
    }),
    aiIpMinute: makeLimiter({
      windowMs: MINUTE,
      limit: aiIpMinute,
      identifier: "ai-ip-minute",
      keyGenerator: (req) => `ai-ip:${ipKeyGenerator(req.ip)}`,
      code: "ai_rate_limited",
      details: aiErrorDetails("minute"),
      message: "Too many AI suggestion requests. Please try again later.",
    }),
    aiIpDay: makeLimiter({
      windowMs: DAY,
      limit: aiIpDay,
      identifier: "ai-ip-day",
      keyGenerator: (req) => `ai-ip:${ipKeyGenerator(req.ip)}`,
      code: "ai_rate_limited",
      details: aiErrorDetails("day"),
      message: "Too many AI suggestion requests. Please try again later.",
    }),
    aiUserMinute: makeLimiter({
      windowMs: MINUTE,
      limit: aiUserMinute,
      identifier: "ai-user-minute",
      keyGenerator: userKey("ai-user"),
      code: "ai_rate_limited",
      details: aiErrorDetails("minute"),
      message: "Too many AI suggestion requests. Please try again later.",
    }),
    aiUserDay: makeLimiter({
      windowMs: DAY,
      limit: aiUserDay,
      identifier: "ai-user-day",
      keyGenerator: userKey("ai-user"),
      code: "ai_rate_limited",
      details: aiErrorDetails("day"),
      message: "Too many AI suggestion requests. Please try again later.",
    }),
  };
}

export function isWriteMethod(method) {
  return WRITE_METHODS.has(String(method || "").toUpperCase());
}

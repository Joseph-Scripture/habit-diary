import { rateLimit, ipKeyGenerator } from "express-rate-limit";

function makeLimiter({ windowMs, limit, message, keyGenerator, skipSuccessfulRequests = false }) {
  return rateLimit({
    windowMs,
    limit,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    skipSuccessfulRequests,
    ...(keyGenerator ? { keyGenerator } : {}),
    handler: (req, res, _next, options) => {
      const resetTime = req.rateLimit?.resetTime;
      const retryAfter = resetTime instanceof Date
        ? Math.max(1, Math.ceil((resetTime.getTime() - Date.now()) / 1000))
        : Math.max(1, Math.ceil(options.windowMs / 1000));
      res.setHeader("Retry-After", String(retryAfter));
      res.status(options.statusCode).json({
        error: {
          code: "rate_limited",
          message: message || "Too many requests. Please try again later.",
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

export function createRateLimiters() {
  const SECOND = 1000;
  const MINUTE = 60 * SECOND;
  const HOUR = 60 * MINUTE;

  return {
    // General ceiling for everything under /v1 (per IP).
    api: makeLimiter({
      windowMs: 15 * MINUTE,
      limit: 300,
      message: "Too many requests. Please try again later.",
    }),
    // Aggregate ceiling for all auth endpoints (per IP).
    auth: makeLimiter({
      windowMs: 15 * MINUTE,
      limit: 30,
      message: "Too many authentication requests. Please try again later.",
    }),
    // Only failed sign-ins count, keyed per IP + email.
    login: makeLimiter({
      windowMs: 15 * MINUTE,
      limit: 10,
      keyGenerator: loginKey,
      skipSuccessfulRequests: true,
      message: "Too many sign-in attempts. Please try again later.",
    }),
    register: makeLimiter({
      windowMs: HOUR,
      limit: 10,
      message: "Too many registration attempts. Please try again later.",
    }),
    forgotPassword: makeLimiter({
      windowMs: 15 * MINUTE,
      limit: 5,
      message: "Too many password reset requests. Please try again later.",
    }),
    resendVerification: makeLimiter({
      windowMs: 15 * MINUTE,
      limit: 5,
      message: "Too many verification email requests. Please try again later.",
    }),
    resetPassword: makeLimiter({
      windowMs: 15 * MINUTE,
      limit: 10,
      message: "Too many password reset attempts. Please try again later.",
    }),
    health: makeLimiter({
      windowMs: MINUTE,
      limit: 120,
      message: "Too many health checks. Please try again later.",
    }),
  };
}

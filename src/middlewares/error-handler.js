import { AppError } from "../lib/app-error.js";
import { mapPrismaError } from "../lib/prisma-errors.js";
import { mapHttpError } from "../lib/http-errors.js";
import { logger } from "../config/logger.js";

const MAX_ERROR_DEPTH = 6;

/**
 * Build a plain, JSON-safe description of an error and its full cause chain.
 * Prisma/driver errors carry their useful details in non-enumerable `cause`
 * properties and in `meta` (often several levels deep), so logging only
 * `err.message` hides the real failure. The logger's redaction still applies
 * to every key in this object.
 */
export function serializeError(value, depth = 0, seen = new Set()) {
  if (value === null || value === undefined) return value;
  if (typeof value !== "object") return String(value);
  if (seen.has(value)) return "[Circular]";
  if (depth > MAX_ERROR_DEPTH) return "[Truncated]";
  seen.add(value);

  const out = {
    name: value.name || value.constructor?.name || "Error",
    message: typeof value.message === "string" ? value.message : String(value),
  };
  if (value.code !== undefined) out.code = value.code;
  if (value.statusCode !== undefined) out.statusCode = value.statusCode;
  if (value.status !== undefined) out.status = value.status;
  if (value.meta !== undefined) out.meta = value.meta;
  if (value.originalCode !== undefined) out.originalCode = value.originalCode;
  if (value.originalMessage !== undefined) out.originalMessage = value.originalMessage;
  if (value.stack) out.stack = value.stack;
  if (value.cause !== undefined) out.cause = serializeError(value.cause, depth + 1, seen);
  return out;
}

function firstNonEmptyMessage(error, depth = 0, seen = new Set()) {
  if (!error || typeof error !== "object" || seen.has(error) || depth > MAX_ERROR_DEPTH) return null;
  seen.add(error);
  const meta = error.meta?.driverAdapterError?.cause;
  const candidates = [meta?.originalMessage, meta?.message, error.originalMessage];
  const direct = candidates.find((v) => typeof v === "string" && v.length > 0);
  if (direct) return direct;
  if (typeof error.cause === "string" && error.cause.length > 0) return error.cause;
  const causeMessage = firstNonEmptyMessage(error.cause, depth + 1, seen);
  if (causeMessage) return causeMessage;
  return typeof error.message === "string" && error.message.length > 0 ? error.message : null;
}

function logServerError(label, req, err, extra = {}) {
  const realMessage = firstNonEmptyMessage(err) || err?.message || String(err);
  logger.error(label, {
    requestId: req?.id,
    event: label,
    method: req?.method,
    path: req?.originalUrl || req?.url || req?.path,
    message: realMessage,
    error: serializeError(err),
    ...extra,
  });
}

// eslint-disable-next-line no-unused-vars
export function errorHandler(err, req, res, next) {
  const requestId = req.id;

  if (res.headersSent) {
    logServerError("Error raised after headers sent", req, err);
    return next(err);
  }

  const appError = err instanceof AppError ? err : mapHttpError(err) || mapPrismaError(err);

  if (!appError) {
    logServerError("Unhandled error", req, err);
    return res.status(500).json({ error: { code: "internal_error", message: "An unexpected error occurred." } });
  }

  if (appError.statusCode >= 500) {
    logServerError("Request failed", req, err, {
      code: appError.code,
      responseMessage: appError.message,
    });
  }

  for (const [name, value] of Object.entries(appError.headers || {})) {
    res.setHeader(name, value);
  }

  return res.status(appError.statusCode).json({
    error: {
      code: appError.code,
      message: appError.message,
      ...(appError.details ? { details: appError.details } : {}),
    },
  });
}

import { AppError } from "../lib/app-error.js";
import { mapPrismaError } from "../lib/prisma-errors.js";
import { mapHttpError } from "../lib/http-errors.js";
import { logger } from "../config/logger.js";

// eslint-disable-next-line no-unused-vars
export function errorHandler(err, req, res, next) {
  const requestId = req.id;

  if (res.headersSent) {
    logger.error("Error raised after headers sent", { requestId, message: err?.message });
    return next(err);
  }

  let appError = err instanceof AppError ? err : mapHttpError(err) || mapPrismaError(err);

  if (!appError) {
    logger.error("Unhandled error", { requestId, message: err?.message, stack: err?.stack });
    return res.status(500).json({ error: { code: "internal_error", message: "An unexpected error occurred." } });
  }

  if (appError.statusCode >= 500) {
    logger.error("Request failed", {
      requestId,
      code: appError.code,
      message: appError.message,
      stack: err?.stack,
      cause: appError.cause?.message,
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

import { AppError } from "../lib/app-error.js";

/**
 * Must run after `authenticate`. The role comes from the current database user
 * loaded by the session lookup, so promotions and demotions apply immediately.
 */
export function requireAdmin(req, _res, next) {
  if (req.user?.role !== "admin") {
    return next(new AppError({
      statusCode: 403,
      code: "forbidden",
      message: "Administrator access required.",
    }));
  }
  return next();
}

import { logger } from "../config/logger.js";

function isAdminPath(path) {
  return path === "/v1/admin" || path.startsWith("/v1/admin/");
}

/**
 * Measure backend API traffic only. Admin polling, health checks, docs, CORS
 * preflights and non-API routes are excluded. Failed and rate-limited API
 * requests are included because recording is attached before the limiters and
 * does not depend on the response status.
 */
export function shouldTrackRequest(req) {
  const path = (req.path || "").toLowerCase();
  if (req.method === "OPTIONS") return false;
  if (path !== "/v1" && !path.startsWith("/v1/")) return false;
  return !isAdminPath(path);
}

export function createRequestMetricsMiddleware(metricsService) {
  return function requestMetrics(req, res, next) {
    if (!metricsService || typeof metricsService.record !== "function" || !shouldTrackRequest(req)) {
      return next();
    }

    let recorded = false;
    const record = () => {
      if (recorded) return;
      recorded = true;
      try {
        metricsService.record(req.ip);
      } catch (err) {
        // Metrics must never break or delay the response path.
        logger.warn("Failed to buffer request metric", { message: err?.message || String(err) });
      }
    };

    res.once("finish", record);
    res.once("close", record);
    return next();
  };
}

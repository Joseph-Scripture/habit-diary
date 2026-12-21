import { AppError } from "../lib/app-error.js";

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

function originOf(url) {
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
}

/**
 * CSRF defence for cookie-authenticated state-changing requests.
 * Browsers send Origin (and usually Referer / Sec-Fetch-Site) on cross-site
 * writes; reject anything whose origin is neither this API nor an allowed
 * CORS origin. Non-browser clients (no Origin/Referer/Sec-Fetch-Site) pass.
 */
export function createSameOriginGuard({ allowedOrigins = [] } = {}) {
  const allowed = new Set(allowedOrigins);

  return function requireSameOrigin(req, _res, next) {
    if (SAFE_METHODS.has(req.method)) return next();

    const selfOrigin = `${req.protocol}://${req.get("host")}`;
    const isAllowed = (origin) => origin === selfOrigin || allowed.has(origin);

    const origin = req.headers.origin;
    if (origin) {
      if (!isAllowed(origin)) {
        return next(new AppError({ statusCode: 403, code: "csrf_failed", message: "Request origin is not allowed." }));
      }
      return next();
    }

    const referer = req.headers.referer;
    if (referer) {
      const refererOrigin = originOf(referer);
      if (!refererOrigin || !isAllowed(refererOrigin)) {
        return next(new AppError({ statusCode: 403, code: "csrf_failed", message: "Request origin is not allowed." }));
      }
      return next();
    }

    const fetchSite = req.headers["sec-fetch-site"];
    if (fetchSite && fetchSite !== "same-origin" && fetchSite !== "none") {
      return next(new AppError({ statusCode: 403, code: "csrf_failed", message: "Cross-site request blocked." }));
    }

    return next();
  };
}

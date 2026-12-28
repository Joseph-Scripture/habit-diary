import { AppError } from "../lib/app-error.js";
import { hashToken } from "../lib/crypto.js";
import { isSecureRequest, readSessionToken, clearSessionCookie } from "../lib/session-cookie.js";
import { isWriteMethod } from "./rate-limit.js";

function applyAccountLimiters(req, res, next) {
  const limiters = req.app.locals.limiters;
  if (!limiters) return next();

  if (!isWriteMethod(req.method)) {
    return limiters.authenticated(req, res, next);
  }

  return limiters.authenticated(req, res, (err) => {
    if (err) return next(err);
    return limiters.authenticatedWrite(req, res, next);
  });
}

export async function authenticate(req, res, next) {
  try {
    const secure = isSecureRequest(req);
    const rawToken = readSessionToken(req, secure);
    if (!rawToken) {
      throw new AppError({ statusCode: 401, code: "unauthenticated", message: "Authentication required." });
    }

    const authService = req.app.locals.authService;
    const session = await authService.authenticateSessionDetails(rawToken);

    if (!session?.user) {
      clearSessionCookie(res, secure);
      throw new AppError({ statusCode: 401, code: "unauthenticated", message: "Session expired or invalid." });
    }

    req.user = session.user;
    req.sessionId = session.id;
    req.sessionTokenHash = hashToken(rawToken);
    applyAccountLimiters(req, res, next);
  } catch (err) {
    next(err);
  }
}

import { AppError } from "../lib/app-error.js";
import { hashToken } from "../lib/crypto.js";
import { isSecureRequest, readSessionToken, clearSessionCookie } from "../lib/session-cookie.js";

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
    next();
  } catch (err) {
    next(err);
  }
}

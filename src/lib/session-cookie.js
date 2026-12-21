const BASE_NAME = "session_token";

export function isSecureRequest(req) {
  return req.app.get("env") === "production";
}

export function sessionCookieName(secure) {
  // __Host- requires Secure, Path=/ and no Domain — valid only over HTTPS.
  return secure ? `__Host-${BASE_NAME}` : BASE_NAME;
}

export function sessionCookieOptions({ expiresAt, secure }) {
  return {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    secure: !!secure,
    expires: expiresAt,
  };
}

export function readSessionToken(req, secure) {
  const value = req.cookies?.[sessionCookieName(secure)];
  return typeof value === "string" && value.length > 0 ? value : null;
}

export function setSessionCookie(res, { rawToken, expiresAt, secure }) {
  res.cookie(sessionCookieName(secure), rawToken, sessionCookieOptions({ expiresAt, secure }));
}

export function clearSessionCookie(res, secure) {
  const options = { path: "/", httpOnly: true, sameSite: "lax", secure: !!secure };
  res.clearCookie(sessionCookieName(secure), options);
}

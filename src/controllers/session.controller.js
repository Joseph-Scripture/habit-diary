import { clearSessionCookie, isSecureRequest } from "../lib/session-cookie.js";

export class SessionController {
  constructor(authService) {
    this.authService = authService;
    this.list = this.list.bind(this);
    this.revoke = this.revoke.bind(this);
  }

  async list(req, res, next) {
    try {
      const sessions = await this.authService.listSessions(req.user.id, req.sessionId);
      res.json({ sessions });
    } catch (err) {
      next(err);
    }
  }

  async revoke(req, res, next) {
    try {
      const result = await this.authService.revokeSession(
        req.user.id,
        req.params.id,
        req.sessionId,
      );
      if (result.current) clearSessionCookie(res, isSecureRequest(req));
      res.json(result);
    } catch (err) {
      next(err);
    }
  }
}

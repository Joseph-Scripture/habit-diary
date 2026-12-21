import { hashToken } from "../lib/crypto.js";
import {
  isSecureRequest,
  readSessionToken,
  setSessionCookie,
  clearSessionCookie,
} from "../lib/session-cookie.js";

export class AuthController {
  constructor(authService) {
    this.authService = authService;
    this.register            = this.register.bind(this);
    this.verifyEmail         = this.verifyEmail.bind(this);
    this.resendVerification  = this.resendVerification.bind(this);
    this.login               = this.login.bind(this);
    this.logout              = this.logout.bind(this);
    this.logoutAll           = this.logoutAll.bind(this);
    this.forgotPassword      = this.forgotPassword.bind(this);
    this.resetPassword       = this.resetPassword.bind(this);
    this.me                  = this.me.bind(this);
    this.deleteAccount       = this.deleteAccount.bind(this);
  }

  async register(req, res, next) {
    try {
      const { email, password, name } = req.body;
      await this.authService.register({ email, password, name });
      // Identical response whether or not the email was already registered.
      res.status(201).json({
        message: "Account created. Please check your email to verify your address.",
      });
    } catch (err) { next(err); }
  }

  async verifyEmail(req, res, next) {
    try {
      const result = await this.authService.verifyEmail(req.query.token);
      res.json(result);
    } catch (err) { next(err); }
  }

  async resendVerification(req, res, next) {
    try {
      await this.authService.resendVerification(req.body.email);
      res.json({ message: "If that email is registered and unverified, a new link has been sent." });
    } catch (err) { next(err); }
  }

  async login(req, res, next) {
    try {
      const { email, password } = req.body;
      const { rawToken, expiresAt } = await this.authService.login({ email, password });
      setSessionCookie(res, { rawToken, expiresAt, secure: isSecureRequest(req) });
      res.json({ message: "Signed in successfully." });
    } catch (err) { next(err); }
  }

  async logout(req, res, next) {
    try {
      const secure = isSecureRequest(req);
      const rawToken = readSessionToken(req, secure);
      if (rawToken) await this.authService.logout(hashToken(rawToken));
      clearSessionCookie(res, secure);
      res.json({ message: "Signed out successfully." });
    } catch (err) { next(err); }
  }

  async logoutAll(req, res, next) {
    try {
      await this.authService.logoutAll(req.user.id);
      clearSessionCookie(res, isSecureRequest(req));
      res.json({ message: "Signed out of all sessions." });
    } catch (err) { next(err); }
  }

  async forgotPassword(req, res, next) {
    try {
      await this.authService.forgotPassword(req.body.email);
      res.json({ message: "If that email is registered, a password reset link has been sent." });
    } catch (err) { next(err); }
  }

  async resetPassword(req, res, next) {
    try {
      const { token, password } = req.body;
      const result = await this.authService.resetPassword({ rawToken: token, newPassword: password });
      res.json(result);
    } catch (err) { next(err); }
  }

  async me(req, res, next) {
    try {
      const { id, email, name, timezone, locale, emailVerifiedAt, createdAt } = req.user;
      res.json({ user: { id, email, name, timezone, locale, emailVerifiedAt, createdAt } });
    } catch (err) { next(err); }
  }

  async deleteAccount(req, res, next) {
    try {
      const result = await this.authService.deleteAccount({
        userId: req.user.id,
        password: req.body.password,
      });
      clearSessionCookie(res, isSecureRequest(req));
      res.json(result);
    } catch (err) { next(err); }
  }
}

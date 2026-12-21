import bcrypt from "bcryptjs";
import { AppError } from "../lib/app-error.js";
import { generateToken, hashToken } from "../lib/crypto.js";
import * as defaultMailer from "../lib/mailer.js";
import { logger } from "../config/logger.js";

const BCRYPT_ROUNDS = 12;
// Valid-format bcrypt hash; compared against when the user does not exist so
// the response time does not reveal whether an email is registered.
const DUMMY_HASH = "$2a$12$aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";

const invalidToken = (message) =>
  new AppError({ statusCode: 400, code: "invalid_token", message });

function isUniqueViolation(err) {
  return err?.code === "P2002" || err?.code === "23505";
}

export class AuthService {
  constructor(authRepo, env, mailer = defaultMailer) {
    this.authRepo = authRepo;
    this.env = env;
    this.mailer = mailer;
  }

  // ── Register ──────────────────────────────────────────────────────────────

  async register({ email, password, name }) {
    // Always hash first, whether or not the email is taken, so the response
    // time does not disclose whether an account already exists.
    const passwordHash = await bcrypt.hash(password, BCRYPT_ROUNDS);

    let user;
    try {
      user = await this.authRepo.createUser({ email, name: name || null, passwordHash });
    } catch (err) {
      if (isUniqueViolation(err)) {
        const existing = await this.authRepo.findUserByEmail(email);
        if (existing) await this._notifyExistingAccount(existing);
        return { created: false };
      }
      throw err;
    }

    await this._sendVerificationSafely(user);
    return { created: true };
  }

  async _notifyExistingAccount(user) {
    try {
      await this.mailer.sendAccountExistsEmail({ env: this.env, to: user.email });
    } catch (err) {
      logger.error("Failed to send account-exists email", { userId: user.id, message: err.message });
    }
  }

  async _sendVerificationSafely(user) {
    try {
      await this._sendVerification(user);
    } catch (err) {
      // The token row exists, so the user can request a resend once SMTP recovers.
      logger.error("Failed to send verification email", { userId: user.id, message: err.message });
    }
  }

  async _sendVerification(user) {
    await this.authRepo.deleteUserEmailVerifications(user.id);
    const rawToken = generateToken();
    const tokenHash = hashToken(rawToken);
    const expiresAt = new Date(Date.now() + this.env.EMAIL_VERIFY_TTL_SECONDS * 1000);
    await this.authRepo.createEmailVerification({ userId: user.id, tokenHash, expiresAt });
    await this.mailer.sendVerificationEmail({ env: this.env, to: user.email, token: rawToken });
  }

  // ── Verify email ──────────────────────────────────────────────────────────

  async verifyEmail(rawToken) {
    const record = await this.authRepo.findEmailVerification(hashToken(rawToken));

    if (!record || record.expiresAt < new Date()) {
      throw invalidToken("This verification link is invalid or has expired.");
    }

    const consumed = await this.authRepo.consumeEmailVerification({
      id: record.id,
      userId: record.userId,
      verifiedAt: new Date(),
    });
    if (!consumed) throw invalidToken("This verification link is invalid or has expired.");

    return { message: "Email verified successfully." };
  }

  // ── Login ─────────────────────────────────────────────────────────────────

  async login({ email, password }) {
    const user = await this.authRepo.findUserByEmail(email);
    const passwordMatch = await bcrypt.compare(password, user?.passwordHash || DUMMY_HASH);

    if (!user || !user.passwordHash || !passwordMatch) {
      throw new AppError({ statusCode: 401, code: "invalid_credentials", message: "Invalid email or password." });
    }

    if (!user.emailVerifiedAt) {
      throw new AppError({ statusCode: 403, code: "email_not_verified", message: "Please verify your email address before signing in." });
    }

    return this._createSession(user.id);
  }

  async _createSession(userId) {
    const rawToken = generateToken();
    const tokenHash = hashToken(rawToken);
    const expiresAt = new Date(Date.now() + this.env.SESSION_LIFETIME_SECONDS * 1000);
    await this.authRepo.createSession({ userId, tokenHash, expiresAt });
    return { rawToken, expiresAt };
  }

  // ── Logout ────────────────────────────────────────────────────────────────

  async logout(tokenHash) {
    await this.authRepo.deleteSession(tokenHash).catch(() => {});
  }

  async logoutAll(userId) {
    await this.authRepo.deleteAllUserSessions(userId);
  }

  // ── Forgot password ───────────────────────────────────────────────────────

  async forgotPassword(email) {
    const user = await this.authRepo.findUserByEmail(email);
    if (!user) return; // Don't reveal whether email exists

    await this.authRepo.deleteUserPasswordResets(user.id);
    const rawToken = generateToken();
    const tokenHash = hashToken(rawToken);
    const expiresAt = new Date(Date.now() + this.env.PASSWORD_RESET_TTL_SECONDS * 1000);
    await this.authRepo.createPasswordReset({ userId: user.id, tokenHash, expiresAt });

    try {
      await this.mailer.sendPasswordResetEmail({ env: this.env, to: user.email, token: rawToken });
    } catch (err) {
      logger.error("Failed to send password reset email", { userId: user.id, message: err.message });
    }
  }

  // ── Reset password ────────────────────────────────────────────────────────

  async resetPassword({ rawToken, newPassword }) {
    const record = await this.authRepo.findPasswordReset(hashToken(rawToken));

    if (!record || record.usedAt || record.expiresAt < new Date()) {
      throw invalidToken("This password reset link is invalid, already used, or has expired.");
    }

    const passwordHash = await bcrypt.hash(newPassword, BCRYPT_ROUNDS);
    const consumed = await this.authRepo.consumePasswordReset({
      resetId: record.id,
      userId: record.userId,
      passwordHash,
    });
    if (!consumed) {
      throw invalidToken("This password reset link is invalid, already used, or has expired.");
    }

    return { message: "Password reset successfully. Please sign in with your new password." };
  }

  // ── Resend verification ───────────────────────────────────────────────────

  async resendVerification(email) {
    const user = await this.authRepo.findUserByEmail(email);
    if (!user || user.emailVerifiedAt) return; // Always 200
    await this._sendVerificationSafely(user);
  }

  // ── Account deletion ──────────────────────────────────────────────────────

  async deleteAccount({ userId, password }) {
    const user = await this.authRepo.findUserById(userId);
    const passwordMatch = await bcrypt.compare(password, user?.passwordHash || DUMMY_HASH);

    if (!user || !user.passwordHash || !passwordMatch) {
      throw new AppError({ statusCode: 401, code: "invalid_credentials", message: "Password is incorrect." });
    }

    // Cascades remove sessions, goals, habits, check-ins, journal, tokens, etc.
    await this.authRepo.deleteUser(userId);
    return { message: "Account deleted." };
  }

  // ── Maintenance ───────────────────────────────────────────────────────────

  async cleanupExpired() {
    return this.authRepo.purgeExpired(new Date());
  }

  // ── Authenticate session (called by middleware) ───────────────────────────

  async authenticateSession(rawToken) {
    if (!rawToken) return null;
    const tokenHash = hashToken(rawToken);
    const session = await this.authRepo.findSession(tokenHash);
    if (!session || session.expiresAt < new Date()) return null;
    return session.user;
  }
}

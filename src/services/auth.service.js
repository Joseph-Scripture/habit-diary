import bcrypt from "bcryptjs";
import { AppError } from "../lib/app-error.js";
import { generateToken, hashToken } from "../lib/crypto.js";
import { passwordErrors } from "../lib/password-policy.js";
import * as defaultMailer from "../lib/mailer.js";
import { logger } from "../config/logger.js";
import { notFound } from "../lib/input-rules.js";

const BCRYPT_ROUNDS = 12;
// Valid-format bcrypt hash; compared against when the user does not exist so
// the response time does not reveal whether an email is registered.
const DUMMY_HASH = "$2a$12$aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";

const invalidToken = (message) =>
  new AppError({ statusCode: 400, code: "invalid_token", message });

const emailTaken = () =>
  new AppError({ statusCode: 409, code: "email_taken", message: "An account with this email already exists." });

function isUniqueViolation(err) {
  return err?.code === "P2002" || err?.code === "23505";
}

function normalizeEmail(email) {
  return String(email).trim().toLowerCase();
}

function assertStrongPassword(password) {
  const errors = passwordErrors(password);
  if (errors.length > 0) {
    throw new AppError({
      statusCode: 422,
      code: "validation_error",
      message: "The request contains invalid data.",
      details: { fieldErrors: { password: errors } },
    });
  }
}

export class AuthService {
  constructor(authRepo, env, mailer = defaultMailer) {
    this.authRepo = authRepo;
    this.env = env;
    this.mailer = mailer;
  }

  // ── Register ──────────────────────────────────────────────────────────────

  async register({ email, password, name }) {
    assertStrongPassword(password);
    const normalizedEmail = normalizeEmail(email);

    const existing = await this.authRepo.findUserByEmail(normalizedEmail);
    if (existing) throw emailTaken();

    const passwordHash = await bcrypt.hash(password, BCRYPT_ROUNDS);
    let user;
    try {
      // No email verification: the account is active immediately.
      user = await this.authRepo.createUser({ email: normalizedEmail, name: name || null, passwordHash });
    } catch (err) {
      // A concurrent sign-up may have won the race on the unique email index.
      if (isUniqueViolation(err)) throw emailTaken();
      throw err;
    }

    await this._sendEmailSafely("welcome email", { userId: user.id }, () =>
      this.mailer.sendWelcomeEmail?.({ env: this.env, to: user.email, name: user.name }),
    );
    return { user };
  }

  // ── Login ─────────────────────────────────────────────────────────────────

  async login({ email, password, userAgent = null }) {
    const user = await this.authRepo.findUserByEmail(normalizeEmail(email));
    const passwordMatch = await bcrypt.compare(password, user?.passwordHash || DUMMY_HASH);

    if (!user || !user.passwordHash || !passwordMatch) {
      throw new AppError({ statusCode: 401, code: "invalid_credentials", message: "Invalid email or password." });
    }

    const session = await this._createSession(user.id, userAgent);
    await this._sendEmailSafely("sign-in notification email", { userId: user.id }, () =>
      this.mailer.sendLoginNotificationEmail?.({
        env: this.env,
        to: user.email,
        name: user.name,
        userAgent,
        time: new Date(),
      }),
    );
    return {
      ...session,
      user: {
        id: user.id,
        email: user.email,
        name: user.name,
        timezone: user.timezone,
        locale: user.locale,
        role: user.role,
        createdAt: user.createdAt,
      },
    };
  }

  async _sendEmailSafely(label, context, send) {
    try {
      await send();
    } catch (err) {
      logger.error(`Failed to send ${label}`, {
        ...context,
        detail: err?.message || String(err),
        ...(err?.status ? { status: err.status } : {}),
      });
    }
  }

  async _createSession(userId, userAgent = null) {
    const rawToken = generateToken();
    const tokenHash = hashToken(rawToken);
    const expiresAt = new Date(Date.now() + this.env.SESSION_LIFETIME_SECONDS * 1000);
    await this.authRepo.createSession({ userId, tokenHash, expiresAt, userAgent });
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
    const user = await this.authRepo.findUserByEmail(normalizeEmail(email));
    if (!user) return; // Don't reveal whether email exists

    await this.authRepo.deleteUserPasswordResets(user.id);
    const rawToken = generateToken();
    const tokenHash = hashToken(rawToken);
    const expiresAt = new Date(Date.now() + this.env.PASSWORD_RESET_TTL_SECONDS * 1000);
    await this.authRepo.createPasswordReset({ userId: user.id, tokenHash, expiresAt });

    await this._sendEmailSafely("password reset email", { userId: user.id }, () =>
      this.mailer.sendPasswordResetEmail?.({
        env: this.env,
        to: user.email,
        token: rawToken,
        name: user.name,
      }),
    );
  }

  // ── Reset password ────────────────────────────────────────────────────────

  async resetPassword({ rawToken, newPassword }) {
    assertStrongPassword(newPassword);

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

  // ── Sessions (called by middleware and Settings) ──────────────────────────

  async authenticateSessionDetails(rawToken) {
    if (!rawToken) return null;
    const tokenHash = hashToken(rawToken);
    const session = await this.authRepo.findSession(tokenHash);
    if (!session || session.expiresAt < new Date()) return null;
    try {
      await this.authRepo.touchSession?.(tokenHash, new Date());
    } catch (err) {
      logger.warn("Failed to update session last-used timestamp", { message: err?.message });
    }
    return session;
  }

  async authenticateSession(rawToken) {
    const session = await this.authenticateSessionDetails(rawToken);
    return session?.user ?? null;
  }

  async listSessions(userId, currentSessionId = null) {
    const sessions = await this.authRepo.listSessions(userId, new Date());
    return sessions.map((session) => ({
      id: session.id,
      createdAt: session.createdAt,
      lastUsedAt: session.lastUsedAt ?? session.createdAt,
      expiresAt: session.expiresAt,
      userAgent: session.userAgent ?? null,
      current: session.id === currentSessionId,
    }));
  }

  async revokeSession(userId, sessionId, currentSessionId = null) {
    const result = await this.authRepo.deleteSessionById(userId, sessionId);
    if (!result?.count) throw notFound("Session not found.");
    return { message: "Session revoked.", current: sessionId === currentSessionId };
  }
}

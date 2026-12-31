import { randomUUID } from "node:crypto";

// In-memory stand-in for AuthRepository (no PostgreSQL needed for HTTP tests).
export class FakeAuthRepo {
  constructor() {
    this.users = new Map();
    this.sessions = new Map();
    this.resets = new Map();
  }

  async findUserByEmail(email) {
    return [...this.users.values()].find((u) => u.email === email) || null;
  }

  async findUserById(id) {
    return this.users.get(id) || null;
  }

  async createUser({ email, name, passwordHash }) {
    if (await this.findUserByEmail(email)) {
      const err = new Error("Unique constraint failed");
      err.code = "P2002";
      throw err;
    }
    const now = new Date();
    const user = {
      id: randomUUID(),
      email,
      name,
      passwordHash,
      timezone: "Africa/Douala",
      locale: "en",
      role: "user",
      createdAt: now,
      updatedAt: now,
    };
    this.users.set(user.id, user);
    const { passwordHash: _omit, ...publicUser } = user;
    return { ...publicUser };
  }

  async updateUser(id, data) {
    const user = this.users.get(id);
    if (!user) {
      const err = new Error("Record not found");
      err.code = "P2025";
      throw err;
    }
    Object.assign(user, data, { updatedAt: new Date() });
    const { passwordHash: _omit, ...publicUser } = user;
    return { ...publicUser };
  }

  async timezoneExists(timezone) {
    try {
      new Intl.DateTimeFormat("en-US", { timeZone: timezone });
      return true;
    } catch {
      return false;
    }
  }

  async deleteUser(id) {
    this.users.delete(id);
    for (const [k, s] of this.sessions) if (s.userId === id) this.sessions.delete(k);
    for (const [k, r] of this.resets) if (r.userId === id) this.resets.delete(k);
  }

  async createSession({ userId, tokenHash, expiresAt, userAgent = null }) {
    const now = new Date();
    const session = {
      id: randomUUID(),
      tokenHash,
      userId,
      createdAt: now,
      lastUsedAt: now,
      expiresAt,
      userAgent,
    };
    this.sessions.set(tokenHash, session);
    return session;
  }

  async findSession(tokenHash) {
    const session = this.sessions.get(tokenHash);
    if (!session) return null;
    const user = this.users.get(session.userId);
    if (!user) return null;
    const { passwordHash: _omit, ...safeUser } = user;
    return { ...session, user: { ...safeUser } };
  }

  async touchSession(tokenHash, now = new Date()) {
    const session = this.sessions.get(tokenHash);
    if (!session) return false;
    if (session.lastUsedAt && now - session.lastUsedAt < 5 * 60 * 1000) return false;
    session.lastUsedAt = now;
    return true;
  }

  async listSessions(userId, now = new Date()) {
    return [...this.sessions.values()]
      .filter((s) => s.userId === userId && s.expiresAt > now)
      .sort((a, b) => b.lastUsedAt - a.lastUsedAt);
  }

  async deleteSessionById(userId, sessionId) {
    for (const [tokenHash, session] of this.sessions) {
      if (session.userId === userId && session.id === sessionId) {
        this.sessions.delete(tokenHash);
        return { count: 1 };
      }
    }
    return { count: 0 };
  }

  withUser(userId, fn) {
    return fn();
  }

  async deleteSession(tokenHash) {
    if (!this.sessions.has(tokenHash)) throw new Error("Session not found");
    this.sessions.delete(tokenHash);
  }

  async deleteAllUserSessions(userId) {
    for (const [k, s] of this.sessions) if (s.userId === userId) this.sessions.delete(k);
  }

  async createPasswordReset({ userId, tokenHash, expiresAt }) {
    const id = randomUUID();
    const record = { id, userId, tokenHash, expiresAt, usedAt: null, createdAt: new Date() };
    this.resets.set(id, record);
    return record;
  }

  async findPasswordReset(tokenHash) {
    return [...this.resets.values()].find((r) => r.tokenHash === tokenHash) || null;
  }

  async consumePasswordReset({ resetId, userId, passwordHash }) {
    const reset = this.resets.get(resetId);
    if (!reset || reset.usedAt) return false;
    reset.usedAt = new Date();
    const user = this.users.get(userId);
    if (user) user.passwordHash = passwordHash;
    await this.deleteAllUserSessions(userId);
    return true;
  }

  async deleteUserPasswordResets(userId) {
    for (const [k, r] of this.resets) if (r.userId === userId) this.resets.delete(k);
  }

  async purgeExpired(now) {
    let sessions = 0;
    let passwordResets = 0;
    for (const [k, s] of this.sessions) if (s.expiresAt < now) { this.sessions.delete(k); sessions++; }
    for (const [k, r] of this.resets) if (r.expiresAt < now || r.usedAt) { this.resets.delete(k); passwordResets++; }
    return { sessions, passwordResets };
  }
}

export function createFakeMailer() {
  const sent = [];
  return {
    sent,
    async sendPasswordResetEmail(args) { sent.push({ type: "password_reset", ...args }); },
    async sendWelcomeEmail(args) { sent.push({ type: "welcome", ...args }); },
    async sendLoginNotificationEmail(args) { sent.push({ type: "login_notification", ...args }); },
    async sendDailyReminderEmail(args) { sent.push({ type: "daily_reminder_email", ...args }); },
    async sendWeeklyReviewEmail(args) { sent.push({ type: "weekly_review_email", ...args }); },
  };
}

export const testEnv = {
  NODE_ENV: "test",
  SESSION_LIFETIME_SECONDS: 3600,
  PASSWORD_RESET_TTL_SECONDS: 3600,
  APP_URL: "http://localhost:5173",
  CORS_ORIGINS: ["http://localhost:5173"],
};

export const stubDb = {
  $queryRaw: async () => [{ "?column?": 1 }],
  $disconnect: async () => {},
};

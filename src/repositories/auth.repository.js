// Safe projection for user objects that travel outside the auth repository.
export const PUBLIC_USER_SELECT = {
  id: true,
  email: true,
  name: true,
  timezone: true,
  locale: true,
  emailVerifiedAt: true,
  createdAt: true,
  updatedAt: true,
};

export class AuthRepository {
  constructor(db) {
    this.db = db;
  }

  // ── Users ────────────────────────────────────────────────────────────────

  // Full row including passwordHash — only for credential checks.
  findUserByEmail(email) {
    return this.db.user.findUnique({ where: { email } });
  }

  findUserById(id) {
    return this.db.user.findUnique({ where: { id } });
  }

  createUser({ email, name, passwordHash }) {
    return this.db.user.create({
      data: { email, name, passwordHash },
      select: PUBLIC_USER_SELECT,
    });
  }

  updateUser(id, data) {
    return this.db.user.update({ where: { id }, data, select: PUBLIC_USER_SELECT });
  }

  deleteUser(id) {
    return this.db.user.delete({ where: { id } });
  }

  // ── Sessions ─────────────────────────────────────────────────────────────

  createSession({ userId, tokenHash, expiresAt }) {
    return this.db.session.create({ data: { userId, tokenHash, expiresAt } });
  }

  // Never select passwordHash for a request-scoped user.
  findSession(tokenHash) {
    return this.db.session.findUnique({
      where: { tokenHash },
      select: {
        tokenHash: true,
        userId: true,
        expiresAt: true,
        user: { select: PUBLIC_USER_SELECT },
      },
    });
  }

  deleteSession(tokenHash) {
    return this.db.session.delete({ where: { tokenHash } });
  }

  deleteAllUserSessions(userId) {
    return this.db.session.deleteMany({ where: { userId } });
  }

  // ── Email verification ───────────────────────────────────────────────────

  createEmailVerification({ userId, tokenHash, expiresAt }) {
    return this.db.emailVerification.create({ data: { userId, tokenHash, expiresAt } });
  }

  findEmailVerification(tokenHash) {
    return this.db.emailVerification.findUnique({ where: { tokenHash } });
  }

  // Single-use, atomic: only one concurrent caller can consume the token.
  consumeEmailVerification({ id, userId, verifiedAt }) {
    return this.db.$transaction(async (tx) => {
      const consumed = await tx.emailVerification.deleteMany({ where: { id } });
      if (consumed.count !== 1) return false;
      await tx.user.update({ where: { id: userId }, data: { emailVerifiedAt: verifiedAt } });
      return true;
    });
  }

  deleteUserEmailVerifications(userId) {
    return this.db.emailVerification.deleteMany({ where: { userId } });
  }

  // ── Password reset ───────────────────────────────────────────────────────

  createPasswordReset({ userId, tokenHash, expiresAt }) {
    return this.db.passwordReset.create({ data: { userId, tokenHash, expiresAt } });
  }

  findPasswordReset(tokenHash) {
    return this.db.passwordReset.findUnique({ where: { tokenHash } });
  }

  // Single-use, atomic: consume the token, set the new password and revoke all
  // sessions in one transaction. Returns false if the token was already used.
  consumePasswordReset({ resetId, userId, passwordHash }) {
    return this.db.$transaction(async (tx) => {
      const consumed = await tx.passwordReset.updateMany({
        where: { id: resetId, usedAt: null },
        data: { usedAt: new Date() },
      });
      if (consumed.count !== 1) return false;
      await tx.user.update({ where: { id: userId }, data: { passwordHash } });
      await tx.session.deleteMany({ where: { userId } });
      return true;
    });
  }

  deleteUserPasswordResets(userId) {
    return this.db.passwordReset.deleteMany({ where: { userId } });
  }

  // ── Maintenance ──────────────────────────────────────────────────────────

  async purgeExpired(now = new Date()) {
    const [sessions, emailVerifications, passwordResets] = await this.db.$transaction([
      this.db.session.deleteMany({ where: { expiresAt: { lt: now } } }),
      this.db.emailVerification.deleteMany({ where: { expiresAt: { lt: now } } }),
      this.db.passwordReset.deleteMany({
        where: { OR: [{ expiresAt: { lt: now } }, { usedAt: { not: null } }] },
      }),
    ]);
    return {
      sessions: sessions.count,
      emailVerifications: emailVerifications.count,
      passwordResets: passwordResets.count,
    };
  }
}

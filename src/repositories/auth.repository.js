// Safe projection for user objects that travel outside the auth repository.
export const PUBLIC_USER_SELECT = {
  id: true,
  email: true,
  name: true,
  timezone: true,
  locale: true,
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

  // IANA timezone names accepted by PostgreSQL (same source as the DB trigger).
  async timezoneExists(timezone) {
    const rows = await this.db.$queryRaw`
      SELECT EXISTS (SELECT 1 FROM pg_timezone_names WHERE name = ${timezone}) AS valid
    `;
    return rows[0]?.valid === true;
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
    // Cleanup is best-effort maintenance and needs no cross-table atomicity;
    // two plain deletes avoid a transaction when the database connection is
    // cold (e.g. Neon's first request after idle).
    const [sessions, passwordResets] = await Promise.all([
      this.db.session.deleteMany({ where: { expiresAt: { lt: now } } }),
      this.db.passwordReset.deleteMany({
        where: { OR: [{ expiresAt: { lt: now } }, { usedAt: { not: null } }] },
      }),
    ]);
    return {
      sessions: sessions.count,
      passwordResets: passwordResets.count,
    };
  }
}

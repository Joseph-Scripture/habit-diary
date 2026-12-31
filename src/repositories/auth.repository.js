import { randomUUID } from "node:crypto";
import { runWithUserContext } from "../db/tenant-context.js";

// Safe projection for user objects that travel outside the auth repository.
export const PUBLIC_USER_SELECT = {
  id: true,
  email: true,
  name: true,
  timezone: true,
  locale: true,
  role: true,
  createdAt: true,
  updatedAt: true,
};

function mapUserRow(row) {
  if (!row) return null;
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    passwordHash: row.password_hash,
    timezone: row.timezone,
    locale: row.locale,
    role: row.role,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapSessionRow(row) {
  if (!row) return null;
  return {
    tokenHash: row.token_hash,
    id: row.id,
    userId: row.user_id,
    createdAt: row.created_at,
    expiresAt: row.expires_at,
    lastUsedAt: row.last_used_at,
    userAgent: row.user_agent ?? null,
    user: {
      id: row.user_id,
      email: row.email,
      name: row.name,
      timezone: row.timezone,
      locale: row.locale,
      role: row.role,
      createdAt: row.user_created_at,
      updatedAt: row.user_updated_at,
    },
  };
}

function mapPasswordResetRow(row) {
  if (!row) return null;
  return {
    id: row.id,
    userId: row.user_id,
    tokenHash: row.token_hash,
    expiresAt: row.expires_at,
    usedAt: row.used_at,
    createdAt: row.created_at,
  };
}

export class AuthRepository {
  constructor(db) {
    this.db = db;
  }

  // ── Users ────────────────────────────────────────────────────────────────

  // Pre-auth lookup via a narrow SECURITY DEFINER function (no tenant context
  // exists yet). Includes passwordHash only for credential verification.
  async findUserByEmail(email) {
    const rows = await this.db.$queryRaw`
      SELECT id, email, name, password_hash, timezone, locale, role, created_at, updated_at
      FROM auth_find_user_by_email(${email})
    `;
    return mapUserRow(rows[0]);
  }

  findUserById(id) {
    return runWithUserContext(this.db, id, () =>
      this.db.user.findUnique({ where: { id } }),
    );
  }

  createUser({ email, name, passwordHash }) {
    const id = randomUUID();
    return runWithUserContext(this.db, id, () =>
      this.db.user.create({
        data: { id, email, name, passwordHash },
        select: PUBLIC_USER_SELECT,
      }),
    );
  }

  updateUser(id, data) {
    return runWithUserContext(this.db, id, () =>
      this.db.user.update({ where: { id }, data, select: PUBLIC_USER_SELECT }),
    );
  }

  // IANA timezone names accepted by PostgreSQL (same source as the DB trigger).
  async timezoneExists(timezone) {
    const rows = await this.db.$queryRaw`
      SELECT EXISTS (SELECT 1 FROM pg_timezone_names WHERE name = ${timezone}) AS valid
    `;
    return rows[0]?.valid === true;
  }

  deleteUser(id) {
    return runWithUserContext(this.db, id, () =>
      this.db.user.delete({ where: { id } }),
    );
  }

  withUser(userId, fn) {
    return runWithUserContext(this.db, userId, fn);
  }

  // ── Sessions ─────────────────────────────────────────────────────────────

  createSession({ userId, tokenHash, expiresAt, userAgent = null }) {
    return runWithUserContext(this.db, userId, () =>
      this.db.session.create({
        data: {
          userId,
          tokenHash,
          expiresAt,
          userAgent: userAgent ? String(userAgent).trim().slice(0, 512) || null : null,
        },
      }),
    );
  }

  // Pre-auth token lookup via SECURITY DEFINER; never selects passwordHash.
  async findSession(tokenHash) {
    const rows = await this.db.$queryRaw`
      SELECT token_hash, id, user_id, created_at, expires_at, last_used_at, user_agent,
             email, name, timezone, locale, role, user_created_at, user_updated_at
      FROM auth_find_session(${tokenHash})
    `;
    return mapSessionRow(rows[0]);
  }

  async touchSession(tokenHash, now = new Date()) {
    const rows = await this.db.$queryRaw`
      SELECT auth_touch_session(${tokenHash}, ${now}) AS touched
    `;
    return rows[0]?.touched === true;
  }

  listSessions(userId, now = new Date()) {
    return runWithUserContext(this.db, userId, () =>
      this.db.session.findMany({
        where: { userId, expiresAt: { gt: now } },
        orderBy: [{ lastUsedAt: "desc" }, { createdAt: "desc" }],
      }),
    );
  }

  deleteSessionById(userId, sessionId) {
    return runWithUserContext(this.db, userId, () =>
      this.db.session.deleteMany({ where: { id: sessionId, userId } }),
    );
  }

  // Logout may run before/after context is established; delete by token hash
  // through the narrow SECURITY DEFINER function.
  async deleteSession(tokenHash) {
    const rows = await this.db.$queryRaw`
      SELECT auth_delete_session(${tokenHash}) AS deleted
    `;
    return rows[0]?.deleted ?? 0;
  }

  deleteAllUserSessions(userId) {
    return runWithUserContext(this.db, userId, () =>
      this.db.session.deleteMany({ where: { userId } }),
    );
  }

  // ── Password reset ───────────────────────────────────────────────────────

  createPasswordReset({ userId, tokenHash, expiresAt }) {
    return runWithUserContext(this.db, userId, () =>
      this.db.passwordReset.create({ data: { userId, tokenHash, expiresAt } }),
    );
  }

  // Pre-auth token lookup via SECURITY DEFINER.
  async findPasswordReset(tokenHash) {
    const rows = await this.db.$queryRaw`
      SELECT id, user_id, token_hash, expires_at, used_at, created_at
      FROM auth_find_password_reset(${tokenHash})
    `;
    return mapPasswordResetRow(rows[0]);
  }

  // Single-use, atomic: consume the token, set the new password and revoke all
  // sessions in one transaction. Returns false if the token was already used.
  consumePasswordReset({ resetId, userId, passwordHash }) {
    return runWithUserContext(this.db, userId, () =>
      this.db.$transaction(async (tx) => {
        const consumed = await tx.passwordReset.updateMany({
          where: { id: resetId, usedAt: null },
          data: { usedAt: new Date() },
        });
        if (consumed.count !== 1) return false;
        await tx.user.update({ where: { id: userId }, data: { passwordHash } });
        await tx.session.deleteMany({ where: { userId } });
        return true;
      }),
    );
  }

  deleteUserPasswordResets(userId) {
    return runWithUserContext(this.db, userId, () =>
      this.db.passwordReset.deleteMany({ where: { userId } }),
    );
  }

  // ── Maintenance ──────────────────────────────────────────────────────────

  async purgeExpired(now = new Date()) {
    // Cleanup spans all tenants and runs through a SECURITY DEFINER function.
    const rows = await this.db.$queryRaw`
      SELECT sessions_deleted, password_resets_deleted
      FROM auth_purge_expired(${now})
    `;
    return {
      sessions: Number(rows[0]?.sessions_deleted ?? 0),
      passwordResets: Number(rows[0]?.password_resets_deleted ?? 0),
    };
  }
}

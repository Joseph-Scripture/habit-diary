import test from "node:test";
import assert from "node:assert/strict";
import { AuthRepository } from "../src/repositories/auth.repository.js";
import { createTenantDb } from "../src/db/tenant-context.js";

test("purgeExpired uses the SECURITY DEFINER maintenance function", async () => {
  const calls = [];
  const db = {
    $queryRaw: async (strings, ...values) => {
      calls.push({ sql: strings.join("?"), values });
      return [{ sessions_deleted: 3, password_resets_deleted: 2 }];
    },
  };
  const repo = new AuthRepository(db);
  const now = new Date("2026-12-21T12:00:00.000Z");

  const result = await repo.purgeExpired(now);

  assert.deepEqual(result, { sessions: 3, passwordResets: 2 });
  assert.equal(calls.length, 1);
  assert.match(calls[0].sql, /auth_purge_expired\(\?\)/);
  assert.deepEqual(calls[0].values, [now]);
});

test("pre-auth lookups use security-definer functions and map rows", async () => {
  const calls = [];
  const db = {
    $queryRaw: async (strings, ...values) => {
      const sql = strings.join("?");
      calls.push({ sql, values });
      if (sql.includes("auth_find_user_by_email")) {
        return [{
          id: "11111111-1111-1111-1111-111111111111",
          email: "a@example.com",
          name: "Alice",
          password_hash: "hash",
          timezone: "Africa/Douala",
          locale: "en",
          created_at: new Date("2026-01-01T00:00:00.000Z"),
          updated_at: new Date("2026-01-02T00:00:00.000Z"),
        }];
      }
      if (sql.includes("auth_find_session")) {
        return [{
          token_hash: "a".repeat(64),
          user_id: "11111111-1111-1111-1111-111111111111",
          expires_at: new Date("2026-12-31T00:00:00.000Z"),
          email: "a@example.com",
          name: "Alice",
          timezone: "Africa/Douala",
          locale: "en",
          user_created_at: new Date("2026-01-01T00:00:00.000Z"),
          user_updated_at: new Date("2026-01-02T00:00:00.000Z"),
        }];
      }
      if (sql.includes("auth_find_password_reset")) {
        return [{
          id: "22222222-2222-2222-2222-222222222222",
          user_id: "11111111-1111-1111-1111-111111111111",
          token_hash: "b".repeat(64),
          expires_at: new Date("2026-12-31T00:00:00.000Z"),
          used_at: null,
          created_at: new Date("2026-12-21T00:00:00.000Z"),
        }];
      }
      if (sql.includes("auth_delete_session")) {
        return [{ deleted: 1 }];
      }
      throw new Error(`unexpected query: ${sql}`);
    },
  };
  const repo = new AuthRepository(db);

  const user = await repo.findUserByEmail("a@example.com");
  assert.equal(user.passwordHash, "hash");
  assert.equal(user.createdAt.toISOString(), "2026-01-01T00:00:00.000Z");

  const session = await repo.findSession("a".repeat(64));
  assert.equal(session.user.id, user.id);
  assert.equal(session.user.email, "a@example.com");
  assert.equal(session.user.passwordHash, undefined);

  const reset = await repo.findPasswordReset("b".repeat(64));
  assert.equal(reset.userId, user.id);
  assert.equal(reset.tokenHash, "b".repeat(64));
  assert.equal(reset.usedAt, null);

  const deleted = await repo.deleteSession("a".repeat(64));
  assert.equal(deleted, 1);
  assert.equal(calls.length, 4);
});

test("createUser runs inside a tenant transaction with app.current_user_id set", async () => {
  const calls = [];
  const createdAt = new Date("2026-12-21T12:00:00.000Z");
  const tx = {
    $queryRaw: async (strings, ...values) => {
      calls.push({ sql: strings.join("?"), values });
      return [];
    },
    user: {
      create: async (args) => {
        calls.push({ create: args });
        return {
          id: args.data.id,
          email: args.data.email,
          name: args.data.name,
          timezone: "Africa/Douala",
          locale: "en",
          createdAt,
          updatedAt: createdAt,
        };
      },
    },
  };
  const base = {
    $transaction: async (fn) => {
      calls.push({ transaction: true });
      return fn(tx);
    },
  };
  const repo = new AuthRepository(createTenantDb(base));

  const user = await repo.createUser({
    email: "a@example.com",
    name: "Alice",
    passwordHash: "hash",
  });

  assert.match(user.id, /^[0-9a-f-]{36}$/);
  assert.equal(calls.filter((call) => call.transaction).length, 1);
  const setConfig = calls.find((call) => call.sql);
  assert.match(setConfig.sql, /set_config\('app\.current_user_id'/);
  assert.deepEqual(setConfig.values, [user.id]);
  const create = calls.find((call) => call.create);
  assert.equal(create.create.data.id, user.id);
  assert.equal(create.create.data.passwordHash, "hash");
});

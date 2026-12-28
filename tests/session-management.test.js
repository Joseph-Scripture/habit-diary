import test from "node:test";
import assert from "node:assert/strict";
import { createApp } from "../src/app.js";
import { AuthService } from "../src/services/auth.service.js";
import { AuthRepository } from "../src/repositories/auth.repository.js";
import { createTenantDb } from "../src/db/tenant-context.js";
import { hashToken } from "../src/lib/crypto.js";
import { FakeAuthRepo, createFakeMailer, testEnv, stubDb } from "./helpers/fake-auth-repo.js";

const PASSWORD = "Correct-Horse-9";
const ORIGIN = "http://localhost:5173";

async function start() {
  const repo = new FakeAuthRepo();
  const app = createApp({
    db: stubDb,
    env: { ...testEnv, PUSH_ENABLED: false },
    corsOrigins: testEnv.CORS_ORIGINS,
    mailer: createFakeMailer(),
    authRepository: repo,
  });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  return { base, repo, close: () => new Promise((resolve) => server.close(resolve)) };
}

async function request(base, path, { method = "GET", body, headers = {}, cookie } = {}) {
  const finalHeaders = { ...headers };
  if (body !== undefined) finalHeaders["content-type"] ??= "application/json";
  if (cookie) finalHeaders.cookie = cookie;
  const res = await fetch(base + path, {
    method,
    headers: finalHeaders,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let data;
  try { data = JSON.parse(text); } catch { data = text; }
  return { res, data };
}

async function login(base, userAgent) {
  const res = await request(base, "/v1/auth/login", {
    method: "POST",
    body: { email: "alice@example.com", password: PASSWORD },
    headers: { "user-agent": userAgent, origin: ORIGIN },
  });
  const raw = res.res.headers.getSetCookie().find((c) => c.startsWith("session_token="));
  return raw?.split(";")[0];
}

test("AuthService lists active sessions and revokes owned sessions", async () => {
  const repo = new FakeAuthRepo();
  const service = new AuthService(repo, testEnv, createFakeMailer());
  await service.register({ email: "alice@example.com", password: PASSWORD });

  const first = await service.login({ email: "alice@example.com", password: PASSWORD, userAgent: "Firefox on Linux" });
  const second = await service.login({ email: "alice@example.com", password: PASSWORD, userAgent: "Chrome on Android" });
  const firstSession = await service.authenticateSessionDetails(first.rawToken);
  const secondSession = await service.authenticateSessionDetails(second.rawToken);

  const sessions = await service.listSessions(firstSession.user.id, firstSession.id);
  assert.equal(sessions.length, 2);
  const current = sessions.find((s) => s.id === firstSession.id);
  const other = sessions.find((s) => s.id === secondSession.id);
  assert.equal(current.current, true);
  assert.equal(current.userAgent, "Firefox on Linux");
  assert.equal(other.current, false);
  assert.equal(other.userAgent, "Chrome on Android");
  assert.equal("tokenHash" in current, false);

  const revokedOther = await service.revokeSession(firstSession.user.id, other.id, firstSession.id);
  assert.equal(revokedOther.current, false);
  await assert.rejects(
    service.revokeSession(firstSession.user.id, other.id, firstSession.id),
    (err) => err.statusCode === 404 && err.code === "not_found",
  );

  const remaining = await service.listSessions(firstSession.user.id, firstSession.id);
  assert.deepEqual(remaining.map((s) => s.id), [firstSession.id]);
});

test("AuthService throttles session last-used touches to five-minute intervals", async () => {
  const repo = new FakeAuthRepo();
  const service = new AuthService(repo, testEnv, createFakeMailer());
  await service.register({ email: "alice@example.com", password: PASSWORD });
  const login = await service.login({ email: "alice@example.com", password: PASSWORD, userAgent: "Test" });
  const tokenHash = hashToken(login.rawToken);
  const initial = (await repo.findSession(tokenHash)).lastUsedAt;

  const details = await service.authenticateSessionDetails(login.rawToken);
  assert.ok(details.id);
  assert.equal((await repo.findSession(tokenHash)).lastUsedAt.getTime(), initial.getTime());
  assert.equal(await repo.touchSession(tokenHash, new Date(initial.getTime() + 10 * 60 * 1000)), true);
});

test("sessions API lists devices, enforces auth/validation and supports per-session revoke", async (t) => {
  const app = await start();
  t.after(() => app.close());

  await request(app.base, "/v1/auth/register", {
    method: "POST",
    body: { email: "alice@example.com", password: PASSWORD },
    headers: { origin: ORIGIN },
  });
  const firstCookie = await login(app.base, "Firefox on Linux");
  const secondCookie = await login(app.base, "Chrome on Android");

  assert.equal((await request(app.base, "/v1/me/sessions")).res.status, 401);

  const listed = await request(app.base, "/v1/me/sessions", { cookie: firstCookie });
  assert.equal(listed.res.status, 200);
  assert.equal(listed.data.sessions.length, 2);
  assert.equal(listed.data.sessions.filter((s) => s.current).length, 1);
  const current = listed.data.sessions.find((s) => s.current);
  const other = listed.data.sessions.find((s) => !s.current);
  assert.match(current.id, /^[0-9a-f-]{36}$/);
  assert.equal(current.userAgent, "Firefox on Linux");
  assert.equal("tokenHash" in current, false);
  assert.ok(current.createdAt && current.lastUsedAt && current.expiresAt);

  // Invalid UUID is a 422; unknown UUID is a 404.
  assert.equal((await request(app.base, "/v1/me/sessions/not-a-uuid", {
    method: "DELETE", cookie: firstCookie, headers: { origin: ORIGIN },
  })).res.status, 422);
  assert.equal((await request(app.base, "/v1/me/sessions/11111111-1111-4111-8111-111111111111", {
    method: "DELETE", cookie: firstCookie, headers: { origin: ORIGIN },
  })).res.status, 404);

  const revoked = await request(app.base, `/v1/me/sessions/${other.id}`, {
    method: "DELETE",
    cookie: firstCookie,
    headers: { origin: ORIGIN },
  });
  assert.equal(revoked.res.status, 200);
  assert.equal(revoked.data.current, false);
  assert.equal((await request(app.base, "/v1/auth/me", { cookie: secondCookie })).res.status, 401);
  assert.equal((await request(app.base, "/v1/auth/me", { cookie: firstCookie })).res.status, 200);

  const selfRevoke = await request(app.base, `/v1/me/sessions/${current.id}`, {
    method: "DELETE",
    cookie: firstCookie,
    headers: { origin: ORIGIN },
  });
  assert.equal(selfRevoke.res.status, 200);
  assert.equal(selfRevoke.data.current, true);
  const cleared = selfRevoke.res.headers.getSetCookie().find((c) => c.startsWith("session_token="));
  assert.ok(cleared);
  assert.match(cleared, /expires=Thu, 01 Jan 1970/i);
  assert.equal((await request(app.base, "/v1/auth/me", { cookie: firstCookie })).res.status, 401);
});

test("AuthRepository session helpers use security-definer touch and tenant-scoped queries", async () => {
  const calls = [];
  const tx = {
    $queryRaw: async (strings, ...values) => {
      calls.push({ sql: strings.join("?"), values, tx: true });
      return [{ touched: true }];
    },
    session: {
      findMany: async (args) => {
        calls.push({ findMany: args });
        return [{ id: "s1", userId: "u1", lastUsedAt: new Date(), createdAt: new Date(), expiresAt: new Date(), userAgent: "UA" }];
      },
      deleteMany: async (args) => {
        calls.push({ deleteMany: args });
        return { count: 1 };
      },
    },
  };
  const base = {
    $queryRaw: async (strings, ...values) => {
      calls.push({ sql: strings.join("?"), values });
      return [{ touched: true }];
    },
    $transaction: async (fn, options) => {
      calls.push({ transaction: options });
      return fn(tx);
    },
  };
  const repo = new AuthRepository(createTenantDb(base));
  const touched = await repo.touchSession("a".repeat(64), new Date("2026-12-28T10:00:00Z"));
  assert.equal(touched, true);
  const touchCall = calls.find((c) => c.sql && c.sql.includes("auth_touch_session"));
  assert.ok(touchCall);
  assert.match(touchCall.sql, /auth_touch_session\(\?,\s*\?\)/);

  const sessions = await repo.listSessions("u1", new Date("2026-12-28T10:00:00Z"));
  assert.equal(sessions.length, 1);
  const findCall = calls.find((c) => c.findMany);
  assert.equal(findCall.findMany.where.userId, "u1");
  assert.ok(findCall.findMany.where.expiresAt.gt instanceof Date);

  const deleted = await repo.deleteSessionById("u1", "00000000-0000-0000-0000-000000000001");
  assert.equal(deleted.count, 1);
  const deleteCall = calls.find((c) => c.deleteMany);
  assert.equal(deleteCall.deleteMany.where.userId, "u1");
});

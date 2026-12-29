import test from "node:test";
import assert from "node:assert/strict";
import bcrypt from "bcryptjs";
import { randomBytes } from "node:crypto";
import { createApp } from "../src/app.js";
import { FakeAuthRepo, createFakeMailer, testEnv, stubDb } from "./helpers/fake-auth-repo.js";
import { FakeHabitRepo } from "./helpers/fake-habit-repo.js";
import { FakeJournalRepo } from "./helpers/fake-journal-repo.js";
import { FakeAiRequestRepo } from "./helpers/fake-ai-request-repo.js";
import { createFakeAiProvider, suggestionsResponse } from "./helpers/fake-ai-provider.js";
import { hashToken } from "../src/lib/crypto.js";

const PASSWORD_HASH = bcrypt.hashSync("Correct-Horse-9", 4);
const ORIGIN = "http://localhost:5173";

async function start(overrides = {}) {
  const repo = overrides.repo || new FakeAuthRepo();
  const habitRepo = overrides.habitRepo || new FakeHabitRepo();
  const journalRepo = overrides.journalRepo || new FakeJournalRepo();
  const aiRequestRepo = overrides.aiRequestRepo || new FakeAiRequestRepo();
  const mailer = overrides.mailer || createFakeMailer();
  const env = { ...testEnv, ...(overrides.env || {}) };
  const app = createApp({
    db: stubDb,
    env,
    corsOrigins: env.CORS_ORIGINS,
    mailer,
    authRepository: repo,
    habitRepository: habitRepo,
    goalRepository: habitRepo,
    journalRepository: journalRepo,
    aiRequestRepository: aiRequestRepo,
    aiProvider: overrides.aiProvider,
    aiService: overrides.aiService,
  });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  return {
    base,
    repo,
    habitRepo,
    mailer,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

async function request(base, path, { method = "POST", body, headers = {}, cookie } = {}) {
  const finalHeaders = { ...headers };
  if (body !== undefined) finalHeaders["content-type"] ??= "application/json";
  if (cookie) finalHeaders.cookie = cookie;
  const res = await fetch(base + path, {
    method,
    headers: finalHeaders,
    body: body === undefined ? undefined : (typeof body === "string" ? body : JSON.stringify(body)),
  });
  const text = await res.text();
  let data;
  try { data = JSON.parse(text); } catch { data = text; }
  return { res, data };
}

async function seedUser(repo, email) {
  const user = await repo.createUser({ email, name: "Test", passwordHash: PASSWORD_HASH });
  const token = randomBytes(32).toString("hex");
  await repo.createSession({
    userId: user.id,
    tokenHash: hashToken(token),
    expiresAt: new Date(Date.now() + 60 * 60 * 1000),
  });
  return { user, cookie: `session_token=${token}` };
}

test("health, docs and the global fallback limiter cover every route", async (t) => {
  const app = await start();
  t.after(() => app.close());

  for (let i = 1; i <= 120; i++) {
    const health = await request(app.base, "/healthz", { method: "GET" });
    assert.equal(health.res.status, 200, `health request ${i}`);
  }
  const healthLimited = await request(app.base, "/healthz", { method: "GET" });
  assert.equal(healthLimited.res.status, 429);
  assert.equal(healthLimited.data.error.code, "rate_limited");
  assert.ok(Number(healthLimited.res.headers.get("retry-after")) >= 1);

  for (let i = 1; i <= 60; i++) {
    const docs = await request(app.base, "/docs.json", { method: "GET" });
    assert.equal(docs.res.status, 200, `docs request ${i}`);
  }
  const docsLimited = await request(app.base, "/docs.json", { method: "GET" });
  assert.equal(docsLimited.res.status, 429);
  assert.equal(docsLimited.data.error.code, "rate_limited");
  assert.ok(Number(docsLimited.res.headers.get("retry-after")) >= 1);

  // 121 health + 61 docs + 418 unknown requests = the 600-request global cap.
  let unknownLimited;
  for (let i = 1; i <= 418; i++) {
    unknownLimited = await request(app.base, "/no-such-route", { method: "GET" });
    assert.equal(unknownLimited.res.status, 404, `unknown request ${i}`);
  }
  unknownLimited = await request(app.base, "/no-such-route", { method: "GET" });
  assert.equal(unknownLimited.res.status, 429);
  assert.equal(unknownLimited.data.error.code, "rate_limited");
  assert.ok(Number(unknownLimited.res.headers.get("retry-after")) >= 1);
});

test("API and auth aggregate limiters return 429 with Retry-After", async (t) => {
  const apiApp = await start();
  t.after(() => apiApp.close());
  for (let i = 1; i <= 300; i++) {
    const res = await request(apiApp.base, "/v1/today", { method: "GET" });
    assert.equal(res.res.status, 401, `/v1 today request ${i}`);
  }
  const apiLimited = await request(apiApp.base, "/v1/today", { method: "GET" });
  assert.equal(apiLimited.res.status, 429);
  assert.equal(apiLimited.data.error.code, "rate_limited");
  assert.ok(Number(apiLimited.res.headers.get("retry-after")) >= 1);

  const authApp = await start();
  t.after(() => authApp.close());
  for (let i = 1; i <= 30; i++) {
    const res = await request(authApp.base, "/v1/auth/me", { method: "GET" });
    assert.equal(res.res.status, 401, `auth request ${i}`);
  }
  const authLimited = await request(authApp.base, "/v1/auth/me", { method: "GET" });
  assert.equal(authLimited.res.status, 429);
  assert.equal(authLimited.data.error.code, "rate_limited");
  assert.ok(Number(authLimited.res.headers.get("retry-after")) >= 1);
});

test("authenticated write and export routes have strict account limits", async (t) => {
  const repo = new FakeAuthRepo();
  const { cookie } = await seedUser(repo, "alice@example.com");
  const app = await start({ repo });
  t.after(() => app.close());

  for (let i = 1; i <= 120; i++) {
    const res = await request(app.base, "/v1/me", {
      method: "PATCH",
      cookie,
      headers: { origin: ORIGIN },
      body: { name: `User ${i}` },
    });
    assert.equal(res.res.status, 200, `profile update ${i}`);
  }
  const writeLimited = await request(app.base, "/v1/me", {
    method: "PATCH",
    cookie,
    headers: { origin: ORIGIN },
    body: { name: "One too many" },
  });
  assert.equal(writeLimited.res.status, 429);
  assert.equal(writeLimited.data.error.code, "rate_limited");
  assert.ok(Number(writeLimited.res.headers.get("retry-after")) >= 1);

  // Export has its own stricter account quota (10/hour).
  for (let i = 1; i <= 10; i++) {
    const res = await request(app.base, "/v1/me/export?format=xml", { method: "GET", cookie });
    assert.equal(res.res.status, 422, `export attempt ${i}`);
  }
  const exportLimited = await request(app.base, "/v1/me/export?format=xml", { method: "GET", cookie });
  assert.equal(exportLimited.res.status, 429);
  assert.equal(exportLimited.data.error.code, "rate_limited");
  assert.ok(Number(exportLimited.res.headers.get("retry-after")) >= 1);
});

test("AI per-user minute HTTP limit rejects bursts with ai_rate_limited", async (t) => {
  const repo = new FakeAuthRepo();
  const habitRepo = new FakeHabitRepo();
  const { user, cookie } = await seedUser(repo, "alice@example.com");
  const goal = habitRepo.seedGoal(user.id, { title: "Read more", description: "One book a month" });
  const provider = createFakeAiProvider(() => suggestionsResponse({ habits: [] }));
  const app = await start({
    repo,
    habitRepo,
    aiProvider: provider,
    env: {
      AI_ENABLED: true,
      AI_MODEL: "test-model",
      AI_USER_LIMIT_PER_MINUTE: 100,
      AI_USER_LIMIT_PER_DAY: 100,
      AI_HTTP_USER_LIMIT_PER_MINUTE: 2,
      AI_HTTP_USER_LIMIT_PER_DAY: 100,
    },
  });
  t.after(() => app.close());

  for (let i = 1; i <= 2; i++) {
    const res = await request(app.base, "/v1/ai/suggestions", {
      cookie,
      headers: { origin: ORIGIN },
      body: { kind: "suggest_habits", goalId: goal.id },
    });
    assert.equal(res.res.status, 200, `AI request ${i}`);
  }
  const limited = await request(app.base, "/v1/ai/suggestions", {
    cookie,
    headers: { origin: ORIGIN },
    body: { kind: "suggest_habits", goalId: goal.id },
  });
  assert.equal(limited.res.status, 429);
  assert.equal(limited.data.error.code, "ai_rate_limited");
  assert.equal(limited.data.error.details.window, "minute");
  assert.ok(Number(limited.res.headers.get("retry-after")) >= 1);
  assert.equal(provider.calls.length, 2);
});

test("AI per-user day HTTP limit rejects after the daily edge quota", async (t) => {
  const repo = new FakeAuthRepo();
  const habitRepo = new FakeHabitRepo();
  const { user, cookie } = await seedUser(repo, "alice@example.com");
  const goal = habitRepo.seedGoal(user.id, { title: "Read more" });
  const provider = createFakeAiProvider(() => suggestionsResponse({ habits: [] }));
  const app = await start({
    repo,
    habitRepo,
    aiProvider: provider,
    env: {
      AI_ENABLED: true,
      AI_MODEL: "test-model",
      AI_USER_LIMIT_PER_MINUTE: 100,
      AI_USER_LIMIT_PER_DAY: 100,
      AI_HTTP_USER_LIMIT_PER_MINUTE: 100,
      AI_HTTP_USER_LIMIT_PER_DAY: 2,
    },
  });
  t.after(() => app.close());

  for (let i = 1; i <= 2; i++) {
    const res = await request(app.base, "/v1/ai/suggestions", {
      cookie,
      headers: { origin: ORIGIN },
      body: { kind: "suggest_habits", goalId: goal.id },
    });
    assert.equal(res.res.status, 200, `AI request ${i}`);
  }
  const limited = await request(app.base, "/v1/ai/suggestions", {
    cookie,
    headers: { origin: ORIGIN },
    body: { kind: "suggest_habits", goalId: goal.id },
  });
  assert.equal(limited.res.status, 429);
  assert.equal(limited.data.error.code, "ai_rate_limited");
  assert.equal(limited.data.error.details.window, "day");
  assert.equal(provider.calls.length, 2);
});

test("AI IP and global edge limits guard before authentication and across accounts", async (t) => {
  // Per-IP limit runs before auth, so even invalid/unauth requests are throttled.
  const ipApp = await start({
    env: {
      AI_ENABLED: true,
      AI_HTTP_IP_LIMIT_PER_MINUTE: 2,
      AI_HTTP_USER_LIMIT_PER_MINUTE: 100,
    },
  });
  t.after(() => ipApp.close());
  for (let i = 1; i <= 2; i++) {
    const res = await request(ipApp.base, "/v1/ai/suggestions", { body: {} });
    assert.equal(res.res.status, 401, `AI IP request ${i}`);
  }
  const ipLimited = await request(ipApp.base, "/v1/ai/suggestions", { body: {} });
  assert.equal(ipLimited.res.status, 429);
  assert.equal(ipLimited.data.error.code, "ai_rate_limited");
  assert.equal(ipLimited.data.error.details.window, "minute");
  assert.ok(Number(ipLimited.res.headers.get("retry-after")) >= 1);

  // Global limit stops account rotation from draining provider quota.
  const repo = new FakeAuthRepo();
  const habitRepo = new FakeHabitRepo();
  const alice = await seedUser(repo, "alice@example.com");
  const bob = await seedUser(repo, "bob@example.com");
  const aliceGoal = habitRepo.seedGoal(alice.user.id, { title: "Alice goal" });
  const bobGoal = habitRepo.seedGoal(bob.user.id, { title: "Bob goal" });
  const provider = createFakeAiProvider(() => suggestionsResponse({ habits: [] }));
  const globalApp = await start({
    repo,
    habitRepo,
    aiProvider: provider,
    env: {
      AI_ENABLED: true,
      AI_MODEL: "test-model",
      AI_USER_LIMIT_PER_MINUTE: 100,
      AI_USER_LIMIT_PER_DAY: 100,
      AI_HTTP_GLOBAL_LIMIT_PER_MINUTE: 1,
      AI_HTTP_USER_LIMIT_PER_MINUTE: 100,
      AI_HTTP_IP_LIMIT_PER_MINUTE: 100,
    },
  });
  t.after(() => globalApp.close());

  const first = await request(globalApp.base, "/v1/ai/suggestions", {
    cookie: alice.cookie,
    headers: { origin: ORIGIN },
    body: { kind: "suggest_habits", goalId: aliceGoal.id },
  });
  assert.equal(first.res.status, 200);
  const second = await request(globalApp.base, "/v1/ai/suggestions", {
    cookie: bob.cookie,
    headers: { origin: ORIGIN },
    body: { kind: "suggest_habits", goalId: bobGoal.id },
  });
  assert.equal(second.res.status, 429);
  assert.equal(second.data.error.code, "ai_rate_limited");
  assert.equal(second.data.error.details.window, "minute");
  assert.equal(provider.calls.length, 1);
});

test("AI request bodies have a strict 16 KB size cap", async (t) => {
  const app = await start();
  t.after(() => app.close());

  const tooLarge = await request(app.base, "/v1/ai/suggestions", {
    body: JSON.stringify({ kind: "plan_goal", goalId: 1, padding: "x".repeat(17 * 1024) }),
  });
  assert.equal(tooLarge.res.status, 413);
  assert.equal(tooLarge.data.error.code, "payload_too_large");
});

test("forgot-password emails are capped per recipient address", async (t) => {
  const repo = new FakeAuthRepo();
  await seedUser(repo, "alice@example.com");
  const app = await start({ repo });
  t.after(() => app.close());

  for (let i = 1; i <= 3; i++) {
    const res = await request(app.base, "/v1/auth/forgot-password", {
      body: { email: "ALICE@example.com" },
    });
    assert.equal(res.res.status, 200, `reset request ${i}`);
  }
  const limited = await request(app.base, "/v1/auth/forgot-password", {
    body: { email: "alice@example.com" },
  });
  assert.equal(limited.res.status, 429);
  assert.equal(limited.data.error.code, "rate_limited");
  assert.match(limited.data.error.message, /password reset emails requested for this address/);
  assert.ok(Number(limited.res.headers.get("retry-after")) >= 1);
  assert.equal(app.mailer.sent.filter((m) => m.type === "password_reset").length, 3);
});

test("login notification emails are capped per account address", async (t) => {
  const repo = new FakeAuthRepo();
  await seedUser(repo, "alice@example.com");
  const app = await start({ repo });
  t.after(() => app.close());

  for (let i = 1; i <= 5; i++) {
    const res = await request(app.base, "/v1/auth/login", {
      body: { email: "alice@example.com", password: "Correct-Horse-9" },
    });
    assert.equal(res.res.status, 200, `login ${i}`);
  }
  const limited = await request(app.base, "/v1/auth/login", {
    body: { email: "alice@example.com", password: "Correct-Horse-9" },
  });
  assert.equal(limited.res.status, 429);
  assert.equal(limited.data.error.code, "rate_limited");
  assert.match(limited.data.error.message, /sign-in notification emails requested for this account/);
  assert.ok(Number(limited.res.headers.get("retry-after")) >= 1);
  assert.equal(app.mailer.sent.filter((m) => m.type === "login_notification").length, 5);
});

test("global email minute cap is shared across register and forgot-password", async (t) => {
  const repo = new FakeAuthRepo();
  await seedUser(repo, "alice@example.com");
  const app = await start({
    repo,
    env: { EMAIL_HTTP_GLOBAL_LIMIT_PER_MINUTE: 1 },
  });
  t.after(() => app.close());

  const registered = await request(app.base, "/v1/auth/register", {
    body: { email: "new@example.com", password: "Correct-Horse-9", name: "New User" },
  });
  assert.equal(registered.res.status, 201);
  assert.equal(app.mailer.sent.length, 1);
  assert.equal(app.mailer.sent[0].type, "welcome");

  const limited = await request(app.base, "/v1/auth/forgot-password", {
    body: { email: "alice@example.com" },
  });
  assert.equal(limited.res.status, 429);
  assert.equal(limited.data.error.code, "rate_limited");
  assert.match(limited.data.error.message, /Too many emails requested/);
  assert.ok(Number(limited.res.headers.get("retry-after")) >= 1);
  assert.equal(app.mailer.sent.length, 1);
});

test("combined per-IP email cap spans login and forgot-password", async (t) => {
  const repo = new FakeAuthRepo();
  await seedUser(repo, "alice@example.com");
  await seedUser(repo, "bob@example.com");
  const app = await start({
    repo,
    env: {
      EMAIL_HTTP_GLOBAL_LIMIT_PER_MINUTE: 100,
      EMAIL_HTTP_GLOBAL_LIMIT_PER_DAY: 1000,
      EMAIL_HTTP_GLOBAL_LIMIT_PER_MONTH: 10000,
      EMAIL_HTTP_IP_LIMIT_PER_HOUR: 2,
    },
  });
  t.after(() => app.close());

  const forgot = await request(app.base, "/v1/auth/forgot-password", {
    body: { email: "alice@example.com" },
  });
  assert.equal(forgot.res.status, 200);

  const firstLogin = await request(app.base, "/v1/auth/login", {
    body: { email: "alice@example.com", password: "Correct-Horse-9" },
  });
  assert.equal(firstLogin.res.status, 200);

  const limited = await request(app.base, "/v1/auth/login", {
    body: { email: "bob@example.com", password: "Correct-Horse-9" },
  });
  assert.equal(limited.res.status, 429);
  assert.equal(limited.data.error.code, "rate_limited");
  assert.match(limited.data.error.message, /from this network/);
  assert.ok(Number(limited.res.headers.get("retry-after")) >= 1);
  assert.equal(app.mailer.sent.length, 2);
});

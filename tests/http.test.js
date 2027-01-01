import test from "node:test";
import assert from "node:assert/strict";
import bcrypt from "bcryptjs";
import { createApp } from "../src/app.js";
import { FakeAuthRepo, createFakeMailer, testEnv, stubDb } from "./helpers/fake-auth-repo.js";
import { FakeHabitRepo } from "./helpers/fake-habit-repo.js";
import { FakeJournalRepo } from "./helpers/fake-journal-repo.js";
import { FakeAiRequestRepo } from "./helpers/fake-ai-request-repo.js";
import { createFakeAiProvider, suggestionsResponse } from "./helpers/fake-ai-provider.js";
import { appDay } from "../src/lib/diary-day.js";
import { addDays, addMonths, monthStartOf } from "../src/lib/date-only.js";

const PASSWORD = "Correct-Horse-9";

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
    goalRepository: overrides.goalRepository || habitRepo,
    journalRepository: journalRepo,
    aiRequestRepository: aiRequestRepo,
    aiProvider: overrides.aiProvider,
    aiService: overrides.aiService,
    adminRepository: overrides.adminRepository,
    adminService: overrides.adminService,
    requestMetricsRepository: overrides.requestMetricsRepository,
    requestMetricsService: overrides.requestMetricsService,
  });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  return {
    base,
    repo,
    habitRepo,
    journalRepo,
    aiRequestRepo,
    mailer,
    env,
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

async function registerAndLogin(base, email = "alice@example.com", password = PASSWORD) {
  await request(base, "/v1/auth/register", { body: { email, password } });
  const login = await request(base, "/v1/auth/login", { body: { email, password } });
  const rawCookie = login.res.headers.getSetCookie().find((c) => c.startsWith("session_token="));
  return { login, cookie: rawCookie?.split(";")[0], rawCookie };
}

async function loginAs(base, email) {
  const login = await request(base, "/v1/auth/login", { body: { email, password: PASSWORD } });
  const raw = login.res.headers.getSetCookie().find((c) => c.startsWith("session_token="));
  return raw?.split(";")[0];
}

test("habits API lists active habits, creates a habit with monthly plan and updates progress", async (t) => {
  const app = await start();
  t.after(() => app.close());

  // Authentication is required on every habits route.
  assert.equal((await request(app.base, "/v1/habits", { method: "GET" })).res.status, 401);
  assert.equal((await request(app.base, "/v1/habits", { body: { title: "x", months: [{ description: "y" }] } })).res.status, 401);
  assert.equal((await request(app.base, "/v1/habits/1", { method: "GET" })).res.status, 401);
  assert.equal((await request(app.base, "/v1/habits/1/months/1", {
    method: "PATCH",
    body: { completed: true },
  })).res.status, 401);

  const { cookie } = await registerAndLogin(app.base);
  const empty = await request(app.base, "/v1/habits", { method: "GET", cookie });
  assert.equal(empty.res.status, 200);
  assert.deepEqual(empty.data, { habits: [] });

  const today = appDay(new Date(), "Africa/Douala");
  const year = Number(today.slice(0, 4));
  const firstMonth = monthStartOf(today);

  const created = await request(app.base, "/v1/habits", {
    method: "POST",
    cookie,
    headers: { origin: ORIGIN },
    body: {
      title: "  Morning run  ",
      schedule: { timesPerWeek: 3, unit: "km", targetAmount: 5, skipsPerMonth: 1 },
      months: [
        { description: " Build the routine " },
        { description: "Run 5 km three times a week" },
        { description: "Complete a 10 km run" },
      ],
      archivedAt: "2020-01-01T00:00:00.000Z",
    },
  });
  assert.equal(created.res.status, 201);
  const habit = created.data.habit;
  assert.equal(habit.title, "Morning run");
  assert.equal(habit.goal.title, `My ${year} habits`);
  assert.equal(habit.goal.year, year);
  assert.equal(habit.currentSchedule.effectiveFrom, today);
  assert.equal(habit.currentSchedule.timesPerWeek, 3);
  assert.equal(habit.currentSchedule.unit, "km");
  assert.equal(habit.currentSchedule.targetAmount, 5);
  assert.equal(habit.currentSchedule.skipsPerMonth, 1);
  assert.equal(habit.currentSchedule.paused, false);
  assert.equal(habit.archivedAt, null);
  assert.deepEqual(habit.months.map((m) => m.month), [
    firstMonth,
    addMonths(firstMonth, 1),
    addMonths(firstMonth, 2),
  ]);
  assert.deepEqual(habit.months.map((m) => m.description), [
    "Build the routine",
    "Run 5 km three times a week",
    "Complete a 10 km run",
  ]);
  assert.equal(habit.months.every((m) => m.completedAt === null), true);
  assert.equal(created.data.passwordHash, undefined);

  // The active list returns the new habit (default goal reused for a second habit).
  const second = await request(app.base, "/v1/habits", {
    method: "POST",
    cookie,
    headers: { origin: ORIGIN },
    body: { title: "Evening walk", months: [{ description: "Walk after dinner" }] },
  });
  assert.equal(second.res.status, 201);
  assert.equal(second.data.habit.goalId, habit.goalId);
  assert.equal(second.data.habit.currentSchedule.timesPerWeek, 7);
  assert.equal(second.data.habit.currentSchedule.unit, null);

  const list = await request(app.base, "/v1/habits", { method: "GET", cookie });
  assert.equal(list.res.status, 200);
  assert.deepEqual(list.data.habits.map((h) => h.title), ["Morning run", "Evening walk"]);
  assert.equal(list.data.habits[0].months.length, 3);

  // Complete and edit a monthly entry.
  const monthId = habit.months[0].id;
  const monthPatch = await request(app.base, `/v1/habits/${habit.id}/months/${monthId}`, {
    method: "PATCH",
    cookie,
    headers: { origin: ORIGIN },
    body: { description: "  Build a steady routine  ", completed: true },
  });
  assert.equal(monthPatch.res.status, 200);
  assert.equal(monthPatch.data.month.description, "Build a steady routine");
  assert.ok(monthPatch.data.month.completedAt);

  const detail = await request(app.base, `/v1/habits/${habit.id}`, { method: "GET", cookie });
  assert.equal(detail.res.status, 200);
  assert.equal(detail.data.habit.months[0].description, "Build a steady routine");
  assert.ok(detail.data.habit.months[0].completedAt);
  assert.equal(detail.data.habit.schedules.length, 1);
  assert.equal(detail.data.habit.schedules[0].effectiveFrom, today);
  assert.equal(detail.data.habit.goal.id, habit.goalId);

  // Archive hides from the active list; includeArchived brings it back.
  const archived = await request(app.base, `/v1/habits/${habit.id}`, {
    method: "PATCH",
    cookie,
    headers: { origin: ORIGIN },
    body: { archived: true },
  });
  assert.equal(archived.res.status, 200);
  assert.ok(archived.data.habit.archivedAt);
  const activeAfterArchive = await request(app.base, "/v1/habits", { method: "GET", cookie });
  assert.deepEqual(activeAfterArchive.data.habits.map((h) => h.title), ["Evening walk"]);
  const all = await request(app.base, "/v1/habits?includeArchived=true", { method: "GET", cookie });
  assert.deepEqual(all.data.habits.map((h) => h.title), ["Morning run", "Evening walk"]);

  const unarchived = await request(app.base, `/v1/habits/${habit.id}`, {
    method: "PATCH",
    cookie,
    headers: { origin: ORIGIN },
    body: { archived: false, title: "Morning run 2" },
  });
  assert.equal(unarchived.data.habit.archivedAt, null);
  assert.equal(unarchived.data.habit.title, "Morning run 2");

  // Delete removes the habit; a second delete is 404.
  const removed = await request(app.base, `/v1/habits/${habit.id}`, {
    method: "DELETE",
    cookie,
    headers: { origin: ORIGIN },
  });
  assert.equal(removed.res.status, 200);
  assert.equal(removed.data.message, "Habit deleted.");
  assert.equal((await request(app.base, `/v1/habits/${habit.id}`, { method: "GET", cookie })).res.status, 404);
});

test("habits API validates input, blocks CSRF and prevents cross-account access", async (t) => {
  const app = await start();
  t.after(() => app.close());

  await request(app.base, "/v1/auth/register", {
    body: { email: "alice@example.com", password: PASSWORD },
  });
  await request(app.base, "/v1/auth/register", {
    body: { email: "bob@example.com", password: PASSWORD },
  });
  const aliceCookie = await loginAs(app.base, "alice@example.com");
  const bobCookie = await loginAs(app.base, "bob@example.com");

  const valid = { title: "Run", months: [{ description: "First" }] };
  const invalidCases = [
    [{ title: "Run" }, "months"],
    [{ title: "Run", months: [] }, "months"],
    [{ title: "Run", months: Array.from({ length: 13 }, () => ({ description: "x" })) }, "months"],
    [{ title: "Run", months: [{ description: "   " }] }, "months[0].description"],
    [{ title: "Run", months: [{ description: "x".repeat(2001) }] }, "months[0].description"],
    [{ title: "   ", months: [{ description: "x" }] }, "title"],
    [{ ...valid, schedule: { timesPerWeek: 8 } }, "schedule.timesPerWeek"],
    [{ ...valid, schedule: { unit: "km" } }, "schedule.targetAmount"],
    [{ ...valid, schedule: { targetAmount: 5 } }, "schedule.unit"],
    [{ ...valid, schedule: { unit: "km", targetAmount: 1.234 } }, "schedule.targetAmount"],
    [{ ...valid, schedule: { paused: "maybe" } }, "schedule.paused"],
    [{ ...valid, schedule: { effectiveFrom: "2026-02-30" } }, "schedule.effectiveFrom"],
    [{ ...valid, milestoneId: 1 }, "milestoneId"],
  ];

  for (const [body, field] of invalidCases) {
    const res = await request(app.base, "/v1/habits", {
      method: "POST",
      cookie: aliceCookie,
      headers: { origin: ORIGIN },
      body,
    });
    assert.equal(res.res.status, 422, `expected 422 for ${JSON.stringify(body)}`);
    assert.equal(res.data.error.code, "validation_error");
    assert.ok(Array.isArray(res.data.error.details?.fieldErrors?.[field]), `missing fieldErrors.${field} in ${JSON.stringify(res.data)}`);
  }
  assert.equal((await request(app.base, "/v1/habits", { method: "GET", cookie: aliceCookie })).data.habits.length, 0);

  // Missing goal is a 404, not a validation error.
  const missingGoal = await request(app.base, "/v1/habits", {
    method: "POST",
    cookie: aliceCookie,
    headers: { origin: ORIGIN },
    body: { ...valid, goalId: 9999 },
  });
  assert.equal(missingGoal.res.status, 404);
  assert.equal(missingGoal.data.error.code, "not_found");

  // Cross-origin writes are rejected as CSRF and create nothing.
  const csrf = await request(app.base, "/v1/habits", {
    method: "POST",
    cookie: aliceCookie,
    headers: { origin: "http://evil.example" },
    body: valid,
  });
  assert.equal(csrf.res.status, 403);
  assert.equal(csrf.data.error.code, "csrf_failed");

  const created = await request(app.base, "/v1/habits", {
    method: "POST",
    cookie: aliceCookie,
    headers: { origin: ORIGIN },
    body: { ...valid, months: [{ description: "First" }, { description: "Second" }] },
  });
  assert.equal(created.res.status, 201);
  const habit = created.data.habit;

  // Bob cannot read, edit, complete, archive or delete Alice's habit.
  const bobGet = await request(app.base, `/v1/habits/${habit.id}`, { method: "GET", cookie: bobCookie });
  assert.equal(bobGet.res.status, 404);
  const bobPatch = await request(app.base, `/v1/habits/${habit.id}`, {
    method: "PATCH",
    cookie: bobCookie,
    headers: { origin: ORIGIN },
    body: { title: "Stolen" },
  });
  assert.equal(bobPatch.res.status, 404);
  const bobMonth = await request(app.base, `/v1/habits/${habit.id}/months/${habit.months[0].id}`, {
    method: "PATCH",
    cookie: bobCookie,
    headers: { origin: ORIGIN },
    body: { completed: true },
  });
  assert.equal(bobMonth.res.status, 404);
  const bobDelete = await request(app.base, `/v1/habits/${habit.id}`, {
    method: "DELETE",
    cookie: bobCookie,
    headers: { origin: ORIGIN },
  });
  assert.equal(bobDelete.res.status, 404);
  assert.deepEqual((await request(app.base, "/v1/habits", { method: "GET", cookie: bobCookie })).data.habits, []);
  assert.equal((await request(app.base, `/v1/habits/${habit.id}`, { method: "GET", cookie: aliceCookie })).data.habit.title, "Run");

  // Month update validation and unknown month.
  for (const body of [{}, { description: "   " }, { completed: "maybe" }]) {
    const res = await request(app.base, `/v1/habits/${habit.id}/months/${habit.months[0].id}`, {
      method: "PATCH",
      cookie: aliceCookie,
      headers: { origin: ORIGIN },
      body,
    });
    assert.equal(res.res.status, 422, `expected 422 for ${JSON.stringify(body)}`);
  }
  const badMonth = await request(app.base, `/v1/habits/${habit.id}/months/99999`, {
    method: "PATCH",
    cookie: aliceCookie,
    headers: { origin: ORIGIN },
    body: { completed: true },
  });
  assert.equal(badMonth.res.status, 404);
});

const ORIGIN = "http://localhost:5173";

test("health, 404, security headers and request id", async (t) => {
  const app = await start();
  t.after(() => app.close());

  const health = await request(app.base, "/healthz", { method: "GET", headers: { "x-request-id": "req-123" } });
  assert.equal(health.res.status, 200);
  assert.deepEqual(health.data, { status: "ok", database: "up" });
  assert.equal(health.res.headers.get("x-request-id"), "req-123");
  assert.equal(health.res.headers.get("x-content-type-options"), "nosniff");
  assert.equal(health.res.headers.get("x-frame-options"), "DENY");
  assert.equal(health.res.headers.get("cache-control"), "no-store");
  assert.equal(health.res.headers.get("x-powered-by"), null);
  // HSTS is only sent in production.
  assert.equal(health.res.headers.get("strict-transport-security"), null);

  const missing = await request(app.base, "/nope", { method: "GET" });
  assert.equal(missing.res.status, 404);
  assert.equal(missing.data.error.code, "not_found");
});

test("body parsing errors map to 400/413/415 instead of 500", async (t) => {
  const app = await start();
  t.after(() => app.close());

  const malformed = await request(app.base, "/v1/auth/login", { body: "{not json" });
  assert.equal(malformed.res.status, 400);
  assert.equal(malformed.data.error.code, "invalid_json");

  const wrongType = await request(app.base, "/v1/auth/login", {
    body: JSON.stringify({ email: "a@example.com", password: "x" }),
    headers: { "content-type": "text/plain" },
  });
  assert.equal(wrongType.res.status, 415);
  assert.equal(wrongType.data.error.code, "unsupported_media_type");

  const tooLarge = await request(app.base, "/v1/auth/login", {
    body: JSON.stringify({ email: "a@example.com", password: "a".repeat(1024 * 1024 + 100) }),
  });
  assert.equal(tooLarge.res.status, 413);
  assert.equal(tooLarge.data.error.code, "payload_too_large");
});

test("express-validator returns 422 fieldErrors and sanitizes input", async (t) => {
  const app = await start();
  t.after(() => app.close());

  const invalid = await request(app.base, "/v1/auth/register", {
    body: { email: "not-an-email", password: "short", name: 5 },
  });
  assert.equal(invalid.res.status, 422);
  assert.equal(invalid.data.error.code, "validation_error");
  assert.ok(invalid.data.error.details.fieldErrors.email);
  assert.ok(invalid.data.error.details.fieldErrors.password);
  assert.ok(invalid.data.error.details.fieldErrors.name);

  const objectEmail = await request(app.base, "/v1/auth/register", {
    body: { email: { $ne: null }, password: PASSWORD },
  });
  assert.equal(objectEmail.res.status, 422);

  // Every strength rule is enforced on registration.
  const weakCases = [
    ["Short1!", /between 8 and 72|at least 8/i],
    ["alllowercase1!", /uppercase/],
    ["ALLUPPERCASE1!", /lowercase/],
    ["NoDigitsHere!!", /number/],
    ["NoSpecial123", /special/],
    ["Aa1!" + "x".repeat(69), /between 8 and 72|at most 72/i],
  ];
  for (const [index, [password, pattern]] of weakCases.entries()) {
    const res = await request(app.base, "/v1/auth/register", {
      body: { email: `weak${index}@example.com`, password },
    });
    assert.equal(res.res.status, 422, `password ${JSON.stringify(password)} should be rejected`);
    assert.equal(res.data.error.code, "validation_error");
    const messages = res.data.error.details.fieldErrors.password || [];
    assert.ok(messages.some((m) => pattern.test(m)), `expected ${pattern} in ${JSON.stringify(messages)}`);
  }
  assert.equal(app.repo.users.size, 0);
});

test("register sanitizes input, ignores unknown fields and does not return secrets", async (t) => {
  const app = await start();
  t.after(() => app.close());

  // Email is trimmed + lowercased, name trimmed, extra fields ignored, no secrets returned.
  const ok = await request(app.base, "/v1/auth/register", {
    body: { email: "  Alice@Example.COM  ", password: PASSWORD, name: "  Alice  ", role: "admin" },
  });
  assert.equal(ok.res.status, 201);
  assert.equal(ok.data.message, "Account created successfully. You can now sign in.");
  assert.equal(ok.data.user.email, "alice@example.com");
  assert.equal(ok.data.user.name, "Alice");
  assert.equal(ok.data.user.passwordHash, undefined);
  assert.equal(ok.data.user.role, "user");
  const user = await app.repo.findUserByEmail("alice@example.com");
  assert.ok(user);
  assert.equal(user.name, "Alice");
  assert.equal(user.role, "user");
  assert.notEqual(user.passwordHash, PASSWORD);
  assert.equal(app.mailer.sent.length, 1);
  assert.equal(app.mailer.sent[0].type, "welcome");
  assert.equal(app.mailer.sent[0].to, "alice@example.com");

  // Optional name: blank becomes null; omitted also works.
  const blankName = await request(app.base, "/v1/auth/register", {
    body: { email: "bob@example.com", password: PASSWORD, name: "   " },
  });
  assert.equal(blankName.res.status, 201);
  assert.equal((await app.repo.findUserByEmail("bob@example.com")).name, null);

  const noName = await request(app.base, "/v1/auth/register", {
    body: { email: "carol@example.com", password: PASSWORD },
  });
  assert.equal(noName.res.status, 201);
  assert.equal(noName.data.user.name, null);
});

test("register rejects an existing email with 409 and never returns credentials", async (t) => {
  const app = await start();
  t.after(() => app.close());

  const first = await request(app.base, "/v1/auth/register", {
    body: { email: "alice@example.com", password: PASSWORD },
  });
  assert.equal(first.res.status, 201);

  for (const email of ["alice@example.com", "  ALICE@Example.COM "]) {
    const dup = await request(app.base, "/v1/auth/register", {
      body: { email, password: "Another-Password-8" },
    });
    assert.equal(dup.res.status, 409);
    assert.equal(dup.data.error.code, "email_taken");
    assert.equal(dup.data.error.message, "An account with this email already exists.");
    assert.equal(JSON.stringify(dup.data).includes("passwordHash"), false);
  }
  assert.equal(app.repo.users.size, 1);
  assert.equal(app.mailer.sent.length, 1);
  assert.equal(app.mailer.sent[0].type, "welcome");
});

test("email verification endpoints are no longer mounted", async (t) => {
  const app = await start();
  t.after(() => app.close());

  const verify = await request(app.base, "/v1/auth/verify-email?token=deadbeef", { method: "GET" });
  assert.equal(verify.res.status, 404);
  assert.equal(verify.data.error.code, "not_found");

  const resend = await request(app.base, "/v1/auth/resend-verification", {
    body: { email: "alice@example.com" },
  });
  assert.equal(resend.res.status, 404);
  assert.equal(resend.data.error.code, "not_found");
});

test("full HTTP flow: register is immediately active, login, me, account deletion", async (t) => {
  const app = await start();
  t.after(() => app.close());

  const reg = await request(app.base, "/v1/auth/register", {
    body: { email: "Alice@Example.com", password: PASSWORD, name: "Alice" },
  });
  assert.equal(reg.res.status, 201);
  assert.equal(reg.data.user.email, "alice@example.com");
  assert.equal(app.mailer.sent.length, 1);
  assert.equal(app.mailer.sent[0].type, "welcome");

  // No verification needed: the very next login succeeds.
  const login = await request(app.base, "/v1/auth/login", {
    body: { email: "ALICE@EXAMPLE.COM", password: PASSWORD },
    headers: { origin: ORIGIN, "user-agent": "E2E Browser/1.0" },
  });
  assert.equal(login.res.status, 200);
  assert.equal(login.data.user.email, "alice@example.com");
  assert.equal(login.data.user.role, "user");
  assert.equal(login.data.user.passwordHash, undefined);
  assert.equal(app.mailer.sent.length, 2);
  assert.equal(app.mailer.sent[1].type, "login_notification");
  assert.equal(app.mailer.sent[1].to, "alice@example.com");
  assert.equal(app.mailer.sent[1].userAgent, "E2E Browser/1.0");
  const setCookie = login.res.headers.getSetCookie().find((c) => c.startsWith("session_token="));
  assert.ok(setCookie);
  assert.match(setCookie, /HttpOnly/);
  assert.match(setCookie, /SameSite=Lax/);
  assert.match(setCookie, /Path=\//);
  assert.doesNotMatch(setCookie, /Secure/);
  const cookie = setCookie.split(";")[0];

  const me = await request(app.base, "/v1/auth/me", { method: "GET", cookie });
  assert.equal(me.res.status, 200);
  assert.equal(me.data.user.email, "alice@example.com");
  assert.equal(me.data.user.name, "Alice");
  assert.equal(me.data.user.role, "user");
  assert.equal(me.data.user.passwordHash, undefined);
  assert.equal(me.data.user.emailVerifiedAt, undefined);
  assert.equal(me.data.user.updatedAt, undefined);

  const noAuth = await request(app.base, "/v1/auth/me", { method: "GET" });
  assert.equal(noAuth.res.status, 401);

  const wrongDelete = await request(app.base, "/v1/auth/account", {
    method: "DELETE",
    cookie,
    headers: { origin: ORIGIN },
    body: { password: "Wrong-Password-1" },
  });
  assert.equal(wrongDelete.res.status, 401);
  assert.equal(wrongDelete.data.error.code, "invalid_credentials");
  assert.equal(app.repo.users.size, 1);

  const del = await request(app.base, "/v1/auth/account", {
    method: "DELETE",
    cookie,
    headers: { origin: ORIGIN },
    body: { password: PASSWORD },
  });
  assert.equal(del.res.status, 200);
  assert.equal(del.data.message, "Account deleted.");
  assert.equal(app.repo.users.size, 0);

  const afterDelete = await request(app.base, "/v1/auth/me", { method: "GET", cookie });
  assert.equal(afterDelete.res.status, 401);
});

test("admin overview enforces the persisted admin role and admin traffic is excluded from metrics", async (t) => {
  const recordedRequests = [];
  const metrics = { record: () => recordedRequests.push(true) };
  const seenTokenHashes = [];
  const overview = {
    generatedAt: "2026-12-30T12:00:00.000Z",
    usersTotal: 1,
    requestsLastMinute: 12,
    requestsPerMinute: [{ minute: "2026-12-30T12:00:00Z", requests: 12 }],
    users: [
      {
        id: "11111111-1111-4111-8111-111111111111",
        name: "Alice",
        email: "alice@example.com",
        role: "admin",
        createdAt: "2026-12-30T11:00:00.000Z",
      },
    ],
  };
  const adminService = {
    async getOverview({ sessionTokenHash }) {
      seenTokenHashes.push(sessionTokenHash);
      return overview;
    },
  };
  const app = await start({ adminService, requestMetricsService: metrics });
  t.after(() => app.close());

  const { cookie } = await registerAndLogin(app.base);
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.ok(recordedRequests.length >= 2, "register/login API calls should be tracked");

  const waitForFinish = () => new Promise((resolve) => setTimeout(resolve, 10));

  // Unauthenticated and normal users are rejected before reaching the service.
  let before = recordedRequests.length;
  const unauth = await request(app.base, "/v1/admin/overview", { method: "GET" });
  assert.equal(unauth.res.status, 401);
  assert.equal(unauth.data.error.code, "unauthenticated");

  const normal = await request(app.base, "/v1/admin/overview", { method: "GET", cookie });
  assert.equal(normal.res.status, 403);
  assert.equal(normal.data.error.code, "forbidden");
  assert.equal(seenTokenHashes.length, 0);
  await waitForFinish();
  assert.equal(recordedRequests.length, before, "admin routes must not be counted");

  // Promotion is picked up by the existing session on the next request.
  const user = await app.repo.findUserByEmail("alice@example.com");
  user.role = "admin";
  const ok = await request(app.base, "/v1/admin/overview", { method: "GET", cookie });
  assert.equal(ok.res.status, 200);
  assert.deepEqual(ok.data, overview);
  assert.equal(seenTokenHashes.length, 1);
  assert.match(seenTokenHashes[0], /^[a-f0-9]{64}$/);
  await waitForFinish();
  assert.equal(recordedRequests.length, before, "allowed admin requests must not be counted");

  // Demotion also applies immediately to the same session cookie.
  user.role = "user";
  const demoted = await request(app.base, "/v1/admin/overview", { method: "GET", cookie });
  assert.equal(demoted.res.status, 403);

  // Regular API traffic, including failed requests, is counted; health checks,
  // docs and CORS preflights are not.
  before = recordedRequests.length;
  const me = await request(app.base, "/v1/auth/me", { method: "GET", cookie });
  assert.equal(me.res.status, 200);
  const missing = await request(app.base, "/v1/not-a-route", { method: "GET" });
  assert.equal(missing.res.status, 404);
  const health = await request(app.base, "/healthz", { method: "GET" });
  assert.equal(health.res.status, 200);
  const docs = await request(app.base, "/docs.json", { method: "GET" });
  assert.equal(docs.res.status, 200);
  const preflight = await fetch(`${app.base}/v1/auth/login`, {
    method: "OPTIONS",
    headers: { Origin: ORIGIN, "Access-Control-Request-Method": "POST" },
  });
  assert.equal(preflight.status, 204);
  await waitForFinish();
  assert.equal(recordedRequests.length, before + 2);

  // Rate-limited API requests are still counted (metrics attach before the
  // limiters). The per-recipient forgot-password limiter allows three per window.
  before = recordedRequests.length;
  let limitedStatus = 0;
  for (let i = 0; i < 4; i += 1) {
    const attempt = await request(app.base, "/v1/auth/forgot-password", {
      body: { email: "nobody@example.com" },
      headers: { origin: ORIGIN },
    });
    limitedStatus = attempt.res.status;
    if (i < 3) assert.equal(attempt.res.status, 200);
  }
  assert.equal(limitedStatus, 429);
  await waitForFinish();
  assert.equal(recordedRequests.length, before + 4);

  // A database-side authorization race is translated to the same 403.
  const racing = await start({
    adminService: {
      async getOverview() {
        const err = new Error("admin access required");
        err.code = "42501";
        throw err;
      },
    },
    requestMetricsService: { record: () => {} },
  });
  t.after(() => racing.close());
  const racingLogin = await registerAndLogin(racing.base);
  (await racing.repo.findUserByEmail("alice@example.com")).role = "admin";
  const raced = await request(racing.base, "/v1/admin/overview", { method: "GET", cookie: racingLogin.cookie });
  assert.equal(raced.res.status, 403);
  assert.equal(raced.data.error.code, "forbidden");
});

test("logout and logout-all revoke sessions and clear the cookie", async (t) => {
  const app = await start();
  t.after(() => app.close());

  const { cookie } = await registerAndLogin(app.base);
  assert.equal(app.repo.sessions.size, 1);

  const logout = await request(app.base, "/v1/auth/logout", { cookie });
  assert.equal(logout.res.status, 200);
  assert.equal(app.repo.sessions.size, 0);
  assert.match(logout.res.headers.getSetCookie().join(";"), /session_token=/);

  const loginAgain = await request(app.base, "/v1/auth/login", {
    body: { email: "alice@example.com", password: PASSWORD },
  });
  const cookie2 = loginAgain.res.headers.getSetCookie().find((c) => c.startsWith("session_token=")).split(";")[0];
  const logoutAll = await request(app.base, "/v1/auth/logout-all", { cookie: cookie2 });
  assert.equal(logoutAll.res.status, 200);
  assert.equal(app.repo.sessions.size, 0);
});

test("profile endpoints require authentication and persist profile/preferences updates", async (t) => {
  const app = await start();
  t.after(() => app.close());

  const unauthGet = await request(app.base, "/v1/me", { method: "GET" });
  assert.equal(unauthGet.res.status, 401);
  assert.equal(unauthGet.data.error.code, "unauthenticated");
  const unauthPatch = await request(app.base, "/v1/me", {
    method: "PATCH",
    body: { name: "Nobody" },
    headers: { origin: ORIGIN },
  });
  assert.equal(unauthPatch.res.status, 401);

  await request(app.base, "/v1/auth/register", {
    body: { email: "alice@example.com", password: PASSWORD, name: "Alice" },
  });
  await request(app.base, "/v1/auth/register", {
    body: { email: "bob@example.com", password: PASSWORD, name: "Bob" },
  });
  const aliceCookie = (await request(app.base, "/v1/auth/login", {
    body: { email: "alice@example.com", password: PASSWORD },
  })).res.headers.getSetCookie().find((c) => c.startsWith("session_token=")).split(";")[0];
  const bobCookie = (await request(app.base, "/v1/auth/login", {
    body: { email: "bob@example.com", password: PASSWORD },
  })).res.headers.getSetCookie().find((c) => c.startsWith("session_token=")).split(";")[0];

  const before = await request(app.base, "/v1/me", { method: "GET", cookie: aliceCookie });
  assert.equal(before.res.status, 200);
  assert.equal(before.data.user.email, "alice@example.com");
  assert.equal(before.data.user.name, "Alice");
  assert.equal(before.data.user.timezone, "Africa/Douala");
  assert.equal(before.data.user.locale, "en");
  assert.equal(before.data.user.passwordHash, undefined);
  assert.equal(before.data.user.updatedAt, undefined);

  // Cross-origin PATCH is blocked and changes nothing.
  const blocked = await request(app.base, "/v1/me", {
    method: "PATCH",
    cookie: aliceCookie,
    headers: { origin: "http://evil.example" },
    body: { name: "Hacked" },
  });
  assert.equal(blocked.res.status, 403);
  assert.equal(blocked.data.error.code, "csrf_failed");
  assert.equal((await app.repo.findUserByEmail("alice@example.com")).name, "Alice");

  const patch = await request(app.base, "/v1/me", {
    method: "PATCH",
    cookie: aliceCookie,
    headers: { origin: ORIGIN },
    body: {
      name: "  Alice Cooper  ",
      timezone: " Europe/Paris ",
      locale: "FR",
      email: "hacked@example.com",
      role: "admin",
    },
  });
  assert.equal(patch.res.status, 200);
  assert.equal(patch.data.user.name, "Alice Cooper");
  assert.equal(patch.data.user.timezone, "Europe/Paris");
  assert.equal(patch.data.user.locale, "fr");
  assert.equal(patch.data.user.email, "alice@example.com");
  assert.equal(patch.data.user.passwordHash, undefined);
  assert.equal(patch.data.user.role, "user");

  const after = await request(app.base, "/v1/me", { method: "GET", cookie: aliceCookie });
  assert.equal(after.res.status, 200);
  assert.deepEqual(after.data.user, patch.data.user);

  const aliceStored = await app.repo.findUserByEmail("alice@example.com");
  assert.equal(aliceStored.email, "alice@example.com");
  assert.equal(aliceStored.timezone, "Europe/Paris");
  assert.equal(aliceStored.locale, "fr");

  // Another account is untouched.
  const bob = await request(app.base, "/v1/me", { method: "GET", cookie: bobCookie });
  assert.equal(bob.data.user.name, "Bob");
  assert.equal(bob.data.user.timezone, "Africa/Douala");
  assert.equal(bob.data.user.locale, "en");
});

test("PATCH /v1/me validates name, timezone, locale and clears name with blank/null", async (t) => {
  const app = await start();
  t.after(() => app.close());

  const { cookie } = await registerAndLogin(app.base);
  const cases = [
    [{ timezone: "Mars/Olympus" }, "timezone", /Invalid IANA timezone/],
    [{ timezone: 123 }, "timezone", /must be a string/],
    [{ timezone: "   " }, "timezone", /between 1 and 100/],
    [{ locale: "de" }, "locale", /one of: en, fr/],
    [{ locale: null }, "locale", /must be a string/],
    [{ name: 5 }, "name", /must be a string/],
    [{ name: "x".repeat(101) }, "name", /at most 100/],
    [{}, "request", /At least one/],
    [{ email: "new@example.com" }, "request", /At least one/],
  ];

  for (const [body, field, pattern] of cases) {
    const res = await request(app.base, "/v1/me", {
      method: "PATCH",
      cookie,
      headers: { origin: ORIGIN },
      body,
    });
    assert.equal(res.res.status, 422, `expected 422 for ${JSON.stringify(body)}`);
    assert.equal(res.data.error.code, "validation_error");
    const messages = res.data.error.details.fieldErrors[field] || [];
    assert.ok(messages.some((m) => pattern.test(m)), `expected ${pattern} in ${JSON.stringify(messages)}`);
  }

  // Failed updates left the profile untouched.
  const unchanged = await request(app.base, "/v1/me", { method: "GET", cookie });
  assert.equal(unchanged.data.user.email, "alice@example.com");
  assert.equal(unchanged.data.user.timezone, "Africa/Douala");
  assert.equal(unchanged.data.user.locale, "en");
  assert.equal(unchanged.data.user.name, null);

  const blank = await request(app.base, "/v1/me", {
    method: "PATCH",
    cookie,
    headers: { origin: ORIGIN },
    body: { name: "   " },
  });
  assert.equal(blank.res.status, 200);
  assert.equal(blank.data.user.name, null);

  const nullName = await request(app.base, "/v1/me", {
    method: "PATCH",
    cookie,
    headers: { origin: ORIGIN },
    body: { name: null },
  });
  assert.equal(nullName.res.status, 200);
  assert.equal(nullName.data.user.name, null);

  const singleField = await request(app.base, "/v1/me", {
    method: "PATCH",
    cookie,
    headers: { origin: ORIGIN },
    body: { locale: "fr" },
  });
  assert.equal(singleField.res.status, 200);
  assert.equal(singleField.data.user.locale, "fr");
  assert.equal(singleField.data.user.timezone, "Africa/Douala");
});

test("CSRF guard blocks cross-origin writes and CORS always varies on Origin", async (t) => {
  const app = await start();
  t.after(() => app.close());

  const creds = { email: "a@example.com", password: "Wrong-Password-1" };

  const evil = await request(app.base, "/v1/auth/login", { body: creds, headers: { origin: "http://evil.example" } });
  assert.equal(evil.res.status, 403);
  assert.equal(evil.data.error.code, "csrf_failed");
  assert.equal(evil.res.headers.get("access-control-allow-origin"), null);
  assert.match(evil.res.headers.get("vary"), /Origin/);

  const evilReferer = await request(app.base, "/v1/auth/login", {
    body: creds,
    headers: { referer: "http://evil.example/page" },
  });
  assert.equal(evilReferer.res.status, 403);

  const crossSite = await request(app.base, "/v1/auth/login", {
    body: creds,
    headers: { "sec-fetch-site": "cross-site" },
  });
  assert.equal(crossSite.res.status, 403);

  const allowed = await request(app.base, "/v1/auth/login", { body: creds, headers: { origin: ORIGIN } });
  assert.equal(allowed.res.status, 401);
  assert.equal(allowed.res.headers.get("access-control-allow-origin"), ORIGIN);
  assert.equal(allowed.res.headers.get("access-control-allow-credentials"), "true");
  assert.match(allowed.res.headers.get("access-control-expose-headers"), /Content-Disposition/i);

  const preflight = await request(app.base, "/v1/auth/login", {
    method: "OPTIONS",
    headers: {
      origin: ORIGIN,
      "access-control-request-method": "POST",
      "access-control-request-headers": "content-type",
    },
  });
  assert.equal(preflight.res.status, 204);
  assert.equal(preflight.res.headers.get("access-control-allow-origin"), ORIGIN);
  const vary = preflight.res.headers.get("vary");
  assert.match(vary, /Origin/);
  assert.match(vary, /Access-Control-Request-Headers/);

  const deniedPreflight = await request(app.base, "/v1/auth/login", {
    method: "OPTIONS",
    headers: { origin: "http://evil.example", "access-control-request-method": "POST" },
  });
  assert.equal(deniedPreflight.res.status, 204);
  assert.equal(deniedPreflight.res.headers.get("access-control-allow-origin"), null);
  assert.match(deniedPreflight.res.headers.get("vary"), /Origin/);
});

test("production uses __Host- cookie prefix, Secure and HSTS", async (t) => {
  const repo = new FakeAuthRepo();
  const app = await start({ repo, env: { NODE_ENV: "production" } });
  t.after(() => app.close());

  const passwordHash = await bcrypt.hash(PASSWORD, 12);
  await repo.createUser({ email: "alice@example.com", name: null, passwordHash });

  const health = await request(app.base, "/healthz", { method: "GET" });
  assert.match(health.res.headers.get("strict-transport-security"), /max-age=31536000/);

  const login = await request(app.base, "/v1/auth/login", {
    body: { email: "alice@example.com", password: PASSWORD },
    headers: { origin: ORIGIN },
  });
  assert.equal(login.res.status, 200);
  const setCookie = login.res.headers.getSetCookie().find((c) => c.startsWith("__Host-session_token="));
  assert.ok(setCookie, "expected __Host-session_token cookie");
  assert.match(setCookie, /Secure/);
  assert.match(setCookie, /HttpOnly/);
  assert.match(setCookie, /SameSite=Lax/);
  assert.doesNotMatch(setCookie, /Domain=/);

  const cookie = setCookie.split(";")[0];
  const me = await request(app.base, "/v1/auth/me", { method: "GET", cookie });
  assert.equal(me.res.status, 200);
  assert.equal(me.data.user.email, "alice@example.com");
});

test("Swagger UI and OpenAPI spec document every mounted endpoint", async (t) => {
  const app = await start();
  t.after(() => app.close());

  const specRes = await request(app.base, "/docs.json", { method: "GET" });
  assert.equal(specRes.res.status, 200);
  const spec = specRes.data;
  assert.equal(spec.openapi, "3.0.3");
  assert.equal(spec.info.title, "Habit Diary API");
  assert.deepEqual(spec.tags.map((tag) => tag.name), [
    "Health",
    "Auth",
    "Profile",
    "Habits",
    "Today",
    "Journal",
    "Goals",
    "Milestones",
    "Tasks",
    "AI",
    "Insights",
    "Notifications",
    "Admin",
  ]);

  const expected = {
    "get /healthz": "Check API and database health",
    "get /v1/admin/overview": "Admin dashboard overview",
    "post /v1/auth/register": "Register a new account",
    "post /v1/auth/forgot-password": "Request a password reset link",
    "post /v1/auth/reset-password": "Reset the password with a reset token",
    "post /v1/auth/logout": "Sign out of the current session",
    "post /v1/auth/logout-all": "Sign out of all sessions",
    "get /v1/auth/me": "Get the signed-in user's profile",
    "delete /v1/auth/account": "Delete the signed-in user's account",
    "get /v1/me": "Get the signed-in user's profile and preferences",
    "patch /v1/me": "Update profile and preferences",
    "get /v1/me/sessions": "List active sessions and devices",
    "delete /v1/me/sessions/{id}": "Revoke a session/device",
    "get /v1/me/export": "Export all account content as JSON or CSV ZIP",
    "get /v1/habits": "List the signed-in user's active habits",
    "post /v1/habits": "Create a habit with its first schedule and monthly plan",
    "get /v1/habits/{id}": "Get a habit with its schedule and monthly plan",
    "patch /v1/habits/{id}": "Update, archive or unarchive a habit",
    "delete /v1/habits/{id}": "Delete a habit and its history",
    "patch /v1/habits/{habitId}/months/{monthId}": "Update or complete a monthly plan entry",
    "get /v1/habits/{id}/schedules": "List a habit's schedule versions",
    "post /v1/habits/{id}/schedules": "Add a new schedule version",
    "get /v1/habits/{id}/schedules/effective": "Get the schedule version applicable on a day",
    "patch /v1/habits/{id}/schedules/{effectiveFrom}": "Correct today's schedule version in place",
    "get /v1/habits/{id}/progress": "Get computed progress and streak for a habit",
    "get /v1/habits/{id}/calendar": "Get a habit's check-in calendar for a month",
    "get /v1/habits/{id}/check-ins": "List a habit's check-ins for a date range",
    "put /v1/habits/{id}/check-ins": "Record or update today's check-in (default day)",
    "get /v1/check-ins/{habitId}/{day}": "Get one check-in by habit and day",
    "put /v1/check-ins/{habitId}/{day}": "Record or update a check-in for a day",
    "delete /v1/check-ins/{habitId}/{day}": "Clear a check-in",
    "get /v1/today": "Get the Today view for the current diary day",
    "get /v1/journal": "List days with journal entries in a month",
    "put /v1/journal": "Save today's journal entry (default diary day)",
    "get /v1/journal/{day}": "Get a journal entry for a day",
    "put /v1/journal/{day}": "Save or clear a journal entry for a day",
    "delete /v1/journal/{day}": "Delete a journal entry",
    "get /v1/goals": "List the signed-in user's goals",
    "post /v1/goals": "Create a goal",
    "get /v1/goals/{id}": "Get a goal with milestones, habits, tasks and progress",
    "patch /v1/goals/{id}": "Update or archive/unarchive a goal",
    "delete /v1/goals/{id}": "Delete a goal and all of its children",
    "get /v1/goals/{goalId}/milestones": "List a goal's milestones",
    "post /v1/goals/{goalId}/milestones": "Create a milestone in a goal",
    "put /v1/goals/{goalId}/milestones/order": "Atomically reorder a goal's milestones",
    "get /v1/milestones/{id}": "Get a milestone",
    "patch /v1/milestones/{id}": "Update, complete or uncomplete a milestone",
    "delete /v1/milestones/{id}": "Delete a milestone and unlink its children",
    "get /v1/goals/{goalId}/tasks": "List and filter a goal's tasks",
    "post /v1/goals/{goalId}/tasks": "Create a task in a goal",
    "get /v1/tasks/{id}": "Get a task",
    "patch /v1/tasks/{id}": "Update, complete, uncomplete or re-link a task",
    "delete /v1/tasks/{id}": "Delete a task",
    "post /v1/ai/suggestions": "Request AI planning suggestions (proposals only)",
    "get /v1/insights": "Get habit analytics, heatmap, streaks and goal progress",
    "get /v1/notifications": "Get push notification configuration, preferences and subscriptions",
    "patch /v1/notifications/preferences": "Update reminder preferences",
    "post /v1/notifications/subscriptions": "Register a browser push subscription",
    "delete /v1/notifications/subscriptions/{id}": "Remove a browser push subscription",
  };

  const documented = {};
  for (const [path, item] of Object.entries(spec.paths)) {
    for (const [method, operation] of Object.entries(item)) {
      documented[`${method} ${path}`] = operation.summary;
      assert.ok(operation.summary, `${method} ${path} needs a summary`);
      assert.ok(operation.description, `${method} ${path} needs a description`);
      assert.ok(operation.operationId, `${method} ${path} needs an operationId`);
      assert.ok(operation.tags?.length, `${method} ${path} needs a tag`);
      assert.ok(Object.keys(operation.responses).length > 0, `${method} ${path} needs responses`);
    }
  }
  assert.deepEqual(documented, expected);
  assert.equal(spec.paths["/v1/auth/verify-email"], undefined);
  assert.equal(spec.paths["/v1/auth/resend-verification"], undefined);

  // Operation ids are unique, and cookie-authenticated routes declare security.
  const ids = Object.values(spec.paths).flatMap((item) => Object.values(item).map((op) => op.operationId));
  assert.equal(new Set(ids).size, ids.length);
  assert.deepEqual(spec.paths["/v1/auth/me"].get.security, [{ sessionCookie: [] }]);
  assert.deepEqual(spec.paths["/v1/auth/account"].delete.security, [{ sessionCookie: [] }]);
  assert.deepEqual(spec.paths["/v1/me"].get.security, [{ sessionCookie: [] }]);
  assert.deepEqual(spec.paths["/v1/me"].patch.security, [{ sessionCookie: [] }]);
  for (const [path, method] of [
    ["/v1/habits", "get"],
    ["/v1/habits", "post"],
    ["/v1/habits/{id}", "get"],
    ["/v1/habits/{id}", "patch"],
    ["/v1/habits/{id}", "delete"],
    ["/v1/habits/{habitId}/months/{monthId}", "patch"],
    ["/v1/habits/{id}/schedules", "get"],
    ["/v1/habits/{id}/schedules", "post"],
    ["/v1/habits/{id}/schedules/effective", "get"],
    ["/v1/habits/{id}/schedules/{effectiveFrom}", "patch"],
    ["/v1/habits/{id}/progress", "get"],
    ["/v1/habits/{id}/calendar", "get"],
    ["/v1/habits/{id}/check-ins", "get"],
    ["/v1/habits/{id}/check-ins", "put"],
    ["/v1/check-ins/{habitId}/{day}", "get"],
    ["/v1/check-ins/{habitId}/{day}", "put"],
    ["/v1/check-ins/{habitId}/{day}", "delete"],
    ["/v1/today", "get"],
    ["/v1/journal", "get"],
    ["/v1/journal", "put"],
    ["/v1/journal/{day}", "get"],
    ["/v1/journal/{day}", "put"],
    ["/v1/journal/{day}", "delete"],
    ["/v1/goals", "get"],
    ["/v1/goals", "post"],
    ["/v1/goals/{id}", "get"],
    ["/v1/goals/{id}", "patch"],
    ["/v1/goals/{id}", "delete"],
    ["/v1/goals/{goalId}/milestones", "get"],
    ["/v1/goals/{goalId}/milestones", "post"],
    ["/v1/goals/{goalId}/milestones/order", "put"],
    ["/v1/goals/{goalId}/tasks", "get"],
    ["/v1/goals/{goalId}/tasks", "post"],
    ["/v1/milestones/{id}", "get"],
    ["/v1/milestones/{id}", "patch"],
    ["/v1/milestones/{id}", "delete"],
    ["/v1/tasks/{id}", "get"],
    ["/v1/tasks/{id}", "patch"],
    ["/v1/tasks/{id}", "delete"],
    ["/v1/ai/suggestions", "post"],
    ["/v1/me/sessions", "get"],
    ["/v1/me/sessions/{id}", "delete"],
    ["/v1/me/export", "get"],
    ["/v1/insights", "get"],
    ["/v1/notifications", "get"],
    ["/v1/notifications/preferences", "patch"],
    ["/v1/notifications/subscriptions", "post"],
    ["/v1/notifications/subscriptions/{id}", "delete"],
    ["/v1/admin/overview", "get"],
  ]) {
    assert.deepEqual(spec.paths[path][method].security, [{ sessionCookie: [] }], `${method} ${path}`);
  }
  const createHabitSchema = spec.components.schemas.CreateHabitRequest;
  assert.equal(createHabitSchema.required.includes("months"), true);
  assert.equal(createHabitSchema.properties.months.minItems, 1);
  assert.equal(createHabitSchema.properties.months.maxItems, 12);
  assert.ok(spec.components.schemas.Habit.properties.goal);
  assert.ok(spec.components.schemas.Habit.properties.months);
  assert.ok(spec.components.schemas.Habit.properties.milestone);
  assert.ok(spec.components.schemas.HabitMonth.properties.description);
  assert.equal(spec.components.schemas.UpdateHabitMonthRequest.minProperties, 1);
  assert.equal(spec.components.securitySchemes.sessionCookie.in, "cookie");
  for (const name of [
    "Goal",
    "GoalDetail",
    "GoalResponse",
    "GoalListResponse",
    "Milestone",
    "MilestoneResponse",
    "MilestoneListResponse",
    "Task",
    "TaskResponse",
    "TaskListResponse",
    "TodayResponse",
    "TodayTask",
    "TodayMilestone",
    "TodayHighlights",
    "JournalEntry",
    "JournalEntryResponse",
    "JournalMonthResponse",
    "SaveJournalEntryRequest",
    "CheckInResponse",
    "ScheduleResponse",
    "HabitProgressResponse",
    "HabitStreak",
    "HabitProgressCounts",
    "HabitCalendarResponse",
    "HabitCalendarDay",
    "AiSuggestionRequest",
    "AiSuggestionsResponse",
    "AiMilestoneSuggestion",
    "AiTaskSuggestion",
    "AiHabitSuggestion",
  ]) {
    assert.ok(spec.components.schemas[name], `missing schema ${name}`);
  }
  assert.equal(spec.components.schemas.UpdateGoalRequest.minProperties, 1);
  assert.equal(spec.components.schemas.UpdateMilestoneRequest.minProperties, 1);
  assert.equal(spec.components.schemas.UpdateTaskRequest.minProperties, 1);
  assert.ok(spec.components.parameters.GoalId);
  assert.ok(spec.components.parameters.GoalPathId);
  assert.ok(spec.components.parameters.MilestoneId);
  assert.ok(spec.components.parameters.TaskId);
  assert.ok(spec.components.parameters.Limit);
  assert.ok(spec.components.parameters.Cursor);

  // Profile update documents at least one optional field.
  const updateProfile = spec.components.schemas.UpdateProfileRequest;
  assert.equal(updateProfile.minProperties, 1);
  assert.deepEqual(updateProfile.properties.locale.enum, ["en", "fr"]);
  assert.ok(updateProfile.properties.timezone);
  assert.ok(updateProfile.properties.name);

  // Registration documents success with the user plus the duplicate-email error.
  assert.ok(spec.paths["/v1/auth/register"].post.responses["201"]);
  assert.ok(spec.paths["/v1/auth/register"].post.responses["409"]);
  assert.equal(spec.components.schemas.User.properties.emailVerifiedAt, undefined);
  assert.equal(spec.components.schemas.User.properties.passwordHash, undefined);

  // Swagger UI page is served with a CSP that permits its inline bootstrap.
  const ui = await request(app.base, "/docs", { method: "GET" });
  assert.equal(ui.res.status, 200);
  assert.match(ui.res.headers.get("content-type"), /text\/html/);
  assert.match(String(ui.data), /Swagger UI|swagger-ui/i);
  const uiCsp = ui.res.headers.get("content-security-policy");
  assert.match(uiCsp, /default-src 'self'/);
  assert.match(uiCsp, /'unsafe-inline'/);
  assert.equal(ui.res.headers.get("x-powered-by"), null);

  // The Swagger UI JavaScript bundle is reachable.
  const bundle = await fetch(`${app.base}/docs/swagger-ui-bundle.js`, { redirect: "follow" });
  assert.equal(bundle.status, 200);
  assert.match(bundle.headers.get("content-type"), /javascript/);

  // API responses keep the strict CSP.
  const health = await request(app.base, "/healthz", { method: "GET" });
  assert.equal(health.res.headers.get("content-security-policy"), "default-src 'none'; frame-ancestors 'none'");

  // Documentation can be switched off via DOCS_ENABLED=false.
  const disabled = await start({ env: { DOCS_ENABLED: false } });
  t.after(() => disabled.close());
  assert.equal((await request(disabled.base, "/docs.json", { method: "GET" })).res.status, 404);
});

test("failed logins are rate limited per IP + email with 429 and Retry-After", async (t) => {
  const app = await start();
  t.after(() => app.close());

  let last;
  for (let i = 0; i < 11; i++) {
    last = await request(app.base, "/v1/auth/login", {
      body: { email: "target@example.com", password: "Wrong-Password-1" },
    });
    if (i < 10) assert.equal(last.res.status, 401, `attempt ${i + 1} should be 401`);
  }
  assert.equal(last.res.status, 429);
  assert.equal(last.data.error.code, "rate_limited");
  assert.ok(Number(last.res.headers.get("retry-after")) >= 1);
});

test("daily tracking API: schedules, check-ins and Today with validation and ownership", async (t) => {
  const app = await start();
  t.after(() => app.close());

  // Authentication is required.
  for (const [path, method] of [
    ["/v1/today", "GET"],
    ["/v1/habits/1/schedules", "GET"],
    ["/v1/habits/1/schedules/effective", "GET"],
    ["/v1/habits/1/check-ins", "GET"],
  ]) {
    assert.equal((await request(app.base, path, { method })).res.status, 401, `${method} ${path}`);
  }
  assert.equal((await request(app.base, "/v1/habits/1/check-ins", { method: "PUT", body: { status: "done" } })).res.status, 401);
  assert.equal((await request(app.base, "/v1/check-ins/1/2026-12-21", { method: "PUT", body: { status: "done" } })).res.status, 401);

  await request(app.base, "/v1/auth/register", { body: { email: "alice@example.com", password: PASSWORD } });
  await request(app.base, "/v1/auth/register", { body: { email: "bob@example.com", password: PASSWORD } });
  const aliceCookie = await loginAs(app.base, "alice@example.com");
  const bobCookie = await loginAs(app.base, "bob@example.com");

  const today = appDay(new Date(), "Africa/Douala");
  const startDay = addDays(today, -10);
  const future = addDays(today, 3);
  const authHeaders = { origin: ORIGIN };

  const created = await request(app.base, "/v1/habits", {
    method: "POST",
    cookie: aliceCookie,
    headers: authHeaders,
    body: {
      title: "Run",
      schedule: { effectiveFrom: startDay, timesPerWeek: 3, unit: "km", targetAmount: 5, skipsPerMonth: 2 },
      months: [{ description: "Build up" }],
    },
  });
  assert.equal(created.res.status, 201);
  const habit = created.data.habit;

  // List versions and effective schedule lookup.
  const versions = await request(app.base, `/v1/habits/${habit.id}/schedules`, { method: "GET", cookie: aliceCookie });
  assert.equal(versions.res.status, 200);
  assert.deepEqual(versions.data.schedules.map((s) => s.effectiveFrom), [startDay]);
  const effDefault = await request(app.base, `/v1/habits/${habit.id}/schedules/effective`, { method: "GET", cookie: aliceCookie });
  assert.equal(effDefault.res.status, 200);
  assert.equal(effDefault.data.day, today);
  assert.equal(effDefault.data.schedule.effectiveFrom, startDay);
  const effBefore = await request(app.base, `/v1/habits/${habit.id}/schedules/effective?day=${addDays(startDay, -1)}`, { method: "GET", cookie: aliceCookie });
  assert.equal(effBefore.res.status, 200);
  assert.equal(effBefore.data.schedule, null);

  // Add a new future version.
  const added = await request(app.base, `/v1/habits/${habit.id}/schedules`, {
    method: "POST",
    cookie: aliceCookie,
    headers: authHeaders,
    body: { effectiveFrom: future, timesPerWeek: 4, targetAmount: 8 },
  });
  assert.equal(added.res.status, 201);
  assert.equal(added.data.schedule.effectiveFrom, future);
  assert.equal(added.data.schedule.unit, "km");
  assert.equal(added.data.schedule.targetAmount, 8);

  const duplicate = await request(app.base, `/v1/habits/${habit.id}/schedules`, {
    method: "POST",
    cookie: aliceCookie,
    headers: authHeaders,
    body: { effectiveFrom: future },
  });
  assert.equal(duplicate.res.status, 409);
  assert.equal(duplicate.data.error.code, "schedule_exists");

  const pastVersion = await request(app.base, `/v1/habits/${habit.id}/schedules`, {
    method: "POST",
    cookie: aliceCookie,
    headers: authHeaders,
    body: { effectiveFrom: addDays(today, -5) },
  });
  assert.equal(pastVersion.res.status, 422);
  assert.equal(pastVersion.data.error.code, "schedule_effective_in_past");

  const unitChange = await request(app.base, `/v1/habits/${habit.id}/schedules`, {
    method: "POST",
    cookie: aliceCookie,
    headers: authHeaders,
    body: { effectiveFrom: addDays(today, 5), unit: "pages", targetAmount: 10 },
  });
  assert.equal(unitChange.res.status, 422);
  assert.equal(unitChange.data.error.code, "unit_immutable");

  const effFuture = await request(app.base, `/v1/habits/${habit.id}/schedules/effective?day=${future}`, { method: "GET", cookie: aliceCookie });
  assert.equal(effFuture.data.schedule.effectiveFrom, future);
  assert.equal(effFuture.data.schedule.timesPerWeek, 4);

  // Correct today's version in place; future version is not editable in place.
  const corrected = await request(app.base, `/v1/habits/${habit.id}/schedules/${startDay}`, {
    method: "PATCH",
    cookie: aliceCookie,
    headers: authHeaders,
    body: { timesPerWeek: 5 },
  });
  assert.equal(corrected.res.status, 422);
  assert.equal(corrected.data.error.code, "schedule_effective_in_past");

  const todayVersion = await request(app.base, `/v1/habits/${habit.id}/schedules`, {
    method: "POST",
    cookie: aliceCookie,
    headers: authHeaders,
    body: { effectiveFrom: today, paused: false, timesPerWeek: 3 },
  });
  assert.equal(todayVersion.res.status, 201);
  const correctedToday = await request(app.base, `/v1/habits/${habit.id}/schedules/${today}`, {
    method: "PATCH",
    cookie: aliceCookie,
    headers: authHeaders,
    body: { timesPerWeek: 5, paused: false },
  });
  assert.equal(correctedToday.res.status, 200);
  assert.equal(correctedToday.data.schedule.effectiveFrom, today);
  assert.equal(correctedToday.data.schedule.timesPerWeek, 5);
  assert.equal(correctedToday.data.schedule.unit, "km");

  const futureEdit = await request(app.base, `/v1/habits/${habit.id}/schedules/${future}`, {
    method: "PATCH",
    cookie: aliceCookie,
    headers: authHeaders,
    body: { timesPerWeek: 2 },
  });
  assert.equal(futureEdit.res.status, 422);
  assert.equal(futureEdit.data.error.code, "schedule_not_editable");

  const invalidSchedule = await request(app.base, `/v1/habits/${habit.id}/schedules`, {
    method: "POST",
    cookie: aliceCookie,
    headers: authHeaders,
    body: { effectiveFrom: "2026-02-30" },
  });
  assert.equal(invalidSchedule.res.status, 422);
  assert.equal(invalidSchedule.data.error.code, "validation_error");
  assert.ok(invalidSchedule.data.error.details.fieldErrors.effectiveFrom);

  // Check-in upsert (default day), path form, backfill, get, list and delete.
  const putDefault = await request(app.base, `/v1/habits/${habit.id}/check-ins`, {
    method: "PUT",
    cookie: aliceCookie,
    headers: authHeaders,
    body: { status: "done", amount: 5 },
  });
  assert.equal(putDefault.res.status, 200);
  assert.equal(putDefault.data.checkIn.day, today);
  assert.equal(putDefault.data.checkIn.amount, 5);
  const createdAt = putDefault.data.checkIn.createdAt;

  const putAgain = await request(app.base, `/v1/check-ins/${habit.id}/${today}`, {
    method: "PUT",
    cookie: aliceCookie,
    headers: authHeaders,
    body: { status: "done", amount: 6.5 },
  });
  assert.equal(putAgain.res.status, 200);
  assert.equal(putAgain.data.checkIn.createdAt, createdAt);
  assert.equal(putAgain.data.checkIn.amount, 6.5);

  const backfillDay = addDays(today, -5);
  const backfill = await request(app.base, `/v1/check-ins/${habit.id}/${backfillDay}`, {
    method: "PUT",
    cookie: aliceCookie,
    headers: authHeaders,
    body: { status: "skipped" },
  });
  assert.equal(backfill.res.status, 200);
  assert.equal(backfill.data.checkIn.status, "skipped");
  assert.equal(backfill.data.checkIn.amount, null);

  const listCheckIns = await request(app.base, `/v1/habits/${habit.id}/check-ins?from=${monthStartOf(startDay)}&to=${today}`, {
    method: "GET",
    cookie: aliceCookie,
  });
  assert.equal(listCheckIns.res.status, 200);
  assert.deepEqual(listCheckIns.data.checkIns.map((c) => c.day), [backfillDay, today]);
  assert.ok(listCheckIns.data.skipBudget);

  const fetched = await request(app.base, `/v1/check-ins/${habit.id}/${today}`, { method: "GET", cookie: aliceCookie });
  assert.equal(fetched.res.status, 200);
  assert.equal(fetched.data.checkIn.amount, 6.5);

  const todayView = await request(app.base, "/v1/today", { method: "GET", cookie: aliceCookie });
  assert.equal(todayView.res.status, 200);
  assert.equal(todayView.data.diaryDay, today);
  assert.equal(todayView.data.timezone, "Africa/Douala");
  assert.equal(todayView.data.habits.length, 1);
  assert.equal(todayView.data.habits[0].currentSchedule.timesPerWeek, 5);
  assert.equal(todayView.data.habits[0].todayCheckIn.status, "done");
  assert.equal(todayView.data.habits[0].todayCheckIn.amount, 6.5);
  assert.equal(todayView.data.habits[0].expected, true);
  // The backfill may fall in the previous month near the start of a month, so
  // only count it when it belongs to today's skip-budget month.
  const backfillInCurrentMonth = backfillDay.slice(0, 7) === today.slice(0, 7)
  const expectedSkipUsed = backfillInCurrentMonth ? listCheckIns.data.skipBudget.used : 0
  assert.deepEqual(todayView.data.habits[0].skipBudget, {
    month: today.slice(0, 7),
    limit: 2,
    used: expectedSkipUsed,
    remaining: 2 - expectedSkipUsed,
  });

  // Check-in validation errors use stable codes.
  const cases = [
    [{ day: addDays(today, 1), status: "done", amount: 1 }, 422, "checkin_in_future"],
    [{ day: addDays(startDay, -1), status: "done", amount: 1 }, 422, "checkin_before_start"],
    [{ day: addDays(today, -1), status: "done" }, 422, "amount_required"],
    [{ day: addDays(today, -1), status: "done", amount: 1.234 }, 422, "invalid_amount"],
    [{ day: addDays(today, -1), status: "skipped", amount: 1 }, 422, "amount_not_allowed"],
  ];
  for (const [body, status, code] of cases) {
    const res = await request(app.base, `/v1/check-ins/${habit.id}/${body.day}`, {
      method: "PUT",
      cookie: aliceCookie,
      headers: authHeaders,
      body: { status: body.status, ...(body.amount !== undefined ? { amount: body.amount } : {}) },
    });
    assert.equal(res.res.status, status, JSON.stringify(body));
    assert.equal(res.data.error.code, code, JSON.stringify(body));
  }
  const badStatus = await request(app.base, `/v1/habits/${habit.id}/check-ins`, {
    method: "PUT",
    cookie: aliceCookie,
    headers: authHeaders,
    body: { status: "maybe" },
  });
  assert.equal(badStatus.res.status, 422);
  assert.equal(badStatus.data.error.code, "validation_error");
  assert.ok(badStatus.data.error.details.fieldErrors.status);

  // Archived habits reject new check-ins but existing ones remain editable and hidden from Today.
  await request(app.base, `/v1/habits/${habit.id}`, {
    method: "PATCH",
    cookie: aliceCookie,
    headers: authHeaders,
    body: { archived: true },
  });
  const newAfterArchive = await request(app.base, `/v1/check-ins/${habit.id}/${addDays(today, -1)}`, {
    method: "PUT",
    cookie: aliceCookie,
    headers: authHeaders,
    body: { status: "done", amount: 1 },
  });
  assert.equal(newAfterArchive.res.status, 409);
  assert.equal(newAfterArchive.data.error.code, "habit_archived");
  const editAfterArchive = await request(app.base, `/v1/check-ins/${habit.id}/${today}`, {
    method: "PUT",
    cookie: aliceCookie,
    headers: authHeaders,
    body: { status: "skipped" },
  });
  assert.equal(editAfterArchive.res.status, 200);
  assert.equal(editAfterArchive.data.checkIn.status, "skipped");
  const todayAfterArchive = await request(app.base, "/v1/today", { method: "GET", cookie: aliceCookie });
  assert.deepEqual(todayAfterArchive.data.habits, []);

  // Cross-account access returns 404.
  for (const [path, method, body] of [
    [`/v1/habits/${habit.id}/schedules`, "GET"],
    [`/v1/habits/${habit.id}/schedules/effective`, "GET"],
    [`/v1/habits/${habit.id}/check-ins`, "GET"],
    [`/v1/check-ins/${habit.id}/${today}`, "GET"],
    [`/v1/check-ins/${habit.id}/${today}`, "PUT", { status: "done", amount: 1 }],
    [`/v1/check-ins/${habit.id}/${today}`, "DELETE"],
  ]) {
    const res = await request(app.base, path, {
      method,
      cookie: bobCookie,
      ...(method !== "GET" ? { headers: authHeaders } : {}),
      ...(body ? { body } : {}),
    });
    assert.equal(res.res.status, 404, `${method} ${path}`);
  }
  assert.deepEqual((await request(app.base, "/v1/today", { method: "GET", cookie: bobCookie })).data.habits, []);

  // Delete a check-in and confirm 404 afterwards.
  const removed = await request(app.base, `/v1/check-ins/${habit.id}/${backfillDay}`, {
    method: "DELETE",
    cookie: aliceCookie,
    headers: authHeaders,
  });
  assert.equal(removed.res.status, 200);
  assert.equal(removed.data.message, "Check-in deleted.");
  assert.equal((await request(app.base, `/v1/check-ins/${habit.id}/${backfillDay}`, { method: "GET", cookie: aliceCookie })).res.status, 404);
});

test("goals, milestones and tasks API: CRUD, filters, unlink, ownership and CSRF", async (t) => {
  const app = await start();
  t.after(() => app.close());

  // Authentication is required on all planning routes.
  for (const [path, method] of [
    ["/v1/goals", "GET"],
    ["/v1/goals", "POST"],
    ["/v1/goals/1", "GET"],
    ["/v1/goals/1", "PATCH"],
    ["/v1/goals/1", "DELETE"],
    ["/v1/goals/1/milestones", "GET"],
    ["/v1/goals/1/milestones", "POST"],
    ["/v1/goals/1/milestones/order", "PUT"],
    ["/v1/milestones/1", "GET"],
    ["/v1/milestones/1", "PATCH"],
    ["/v1/milestones/1", "DELETE"],
    ["/v1/goals/1/tasks", "GET"],
    ["/v1/goals/1/tasks", "POST"],
    ["/v1/tasks/1", "GET"],
    ["/v1/tasks/1", "PATCH"],
    ["/v1/tasks/1", "DELETE"],
  ]) {
    assert.equal((await request(app.base, path, { method })).res.status, 401, `${method} ${path}`);
  }

  await request(app.base, "/v1/auth/register", { body: { email: "alice@example.com", password: PASSWORD } });
  await request(app.base, "/v1/auth/register", { body: { email: "bob@example.com", password: PASSWORD } });
  const aliceCookie = await loginAs(app.base, "alice@example.com");
  const bobCookie = await loginAs(app.base, "bob@example.com");
  const authHeaders = { origin: ORIGIN };
  const today = appDay(new Date(), "Africa/Douala");
  const year = Number(today.slice(0, 4));

  // CSRF guard applies to the new write endpoints too.
  const csrf = await request(app.base, "/v1/goals", {
    method: "POST",
    cookie: aliceCookie,
    headers: { origin: "https://evil.example" },
    body: { title: "CSRF" },
  });
  assert.equal(csrf.res.status, 403);
  assert.equal(csrf.data.error.code, "csrf_failed");

  // Create goals, with validation errors.
  const invalidTitle = await request(app.base, "/v1/goals", {
    method: "POST",
    cookie: aliceCookie,
    headers: authHeaders,
    body: { title: "   " },
  });
  assert.equal(invalidTitle.res.status, 422);
  assert.equal(invalidTitle.data.error.code, "validation_error");
  assert.ok(invalidTitle.data.error.details.fieldErrors.title);
  const invalidYear = await request(app.base, "/v1/goals", {
    method: "POST",
    cookie: aliceCookie,
    headers: authHeaders,
    body: { title: "Old goal", year: 2025 },
  });
  assert.equal(invalidYear.res.status, 422);
  assert.ok(invalidYear.data.error.details.fieldErrors.year);

  const createdA = await request(app.base, "/v1/goals", {
    method: "POST",
    cookie: aliceCookie,
    headers: authHeaders,
    body: { title: "  Read more  ", description: "  One book a month  ", year: 2026 },
  });
  assert.equal(createdA.res.status, 201);
  const goalA = createdA.data.goal;
  assert.equal(goalA.title, "Read more");
  assert.equal(goalA.description, "One book a month");
  assert.equal(goalA.year, 2026);
  assert.equal(goalA.isDefault, false);
  assert.deepEqual(goalA.counts, { milestones: 0, habits: 0, tasks: 0, checkIns: 0, schedules: 0 });

  const createdB = await request(app.base, "/v1/goals", {
    method: "POST",
    cookie: aliceCookie,
    headers: authHeaders,
    body: { title: "Run", year: 2027 },
  });
  assert.equal(createdB.res.status, 201);
  const goalB = createdB.data.goal;
  assert.equal(goalB.description, null);
  assert.equal(goalB.year, 2027);

  // A habit without goalId goes to the hidden default goal, which is not a Goal API resource.
  const hiddenHabitRes = await request(app.base, "/v1/habits", {
    method: "POST",
    cookie: aliceCookie,
    headers: authHeaders,
    body: { title: "Default habit", months: [{ description: "Plan" }] },
  });
  assert.equal(hiddenHabitRes.res.status, 201);
  const hiddenHabit = hiddenHabitRes.data.habit;
  assert.equal(hiddenHabit.goal.isDefault, true);
  assert.equal(
    (await request(app.base, `/v1/goals/${hiddenHabit.goalId}`, { method: "GET", cookie: aliceCookie })).res.status,
    404,
  );

  // Create a habit and check-in under goal A, so counts and detail are populated.
  const habitRes = await request(app.base, "/v1/habits", {
    method: "POST",
    cookie: aliceCookie,
    headers: authHeaders,
    body: { title: "Read nightly", goalId: goalA.id, months: [{ description: "Read 20 pages" }] },
  });
  assert.equal(habitRes.res.status, 201);
  const habit = habitRes.data.habit;
  assert.equal(habit.goalId, goalA.id);
  const checkInRes = await request(app.base, `/v1/habits/${habit.id}/check-ins`, {
    method: "PUT",
    cookie: aliceCookie,
    headers: authHeaders,
    body: { status: "done" },
  });
  assert.equal(checkInRes.res.status, 200);

  // List with pagination, year filter and hidden default excluded.
  const page1 = await request(app.base, "/v1/goals?limit=1", { method: "GET", cookie: aliceCookie });
  assert.equal(page1.res.status, 200);
  assert.deepEqual(page1.data.items.map((g) => g.id), [goalB.id]);
  assert.ok(page1.data.nextCursor);
  const page2 = await request(app.base, `/v1/goals?limit=1&cursor=${page1.data.nextCursor}`, {
    method: "GET",
    cookie: aliceCookie,
  });
  assert.equal(page2.res.status, 200);
  assert.deepEqual(page2.data.items.map((g) => g.id), [goalA.id]);
  assert.equal(page2.data.nextCursor, null);
  assert.equal(page2.data.items[0].counts.habits, 1);
  assert.equal(page2.data.items[0].counts.schedules, 1);
  assert.equal(page2.data.items[0].counts.checkIns, 1);
  const filtered = await request(app.base, "/v1/goals?year=2027", { method: "GET", cookie: aliceCookie });
  assert.deepEqual(filtered.data.items.map((g) => g.id), [goalB.id]);
  const badYearQuery = await request(app.base, "/v1/goals?year=20", { method: "GET", cookie: aliceCookie });
  assert.equal(badYearQuery.res.status, 422);
  assert.ok(badYearQuery.data.error.details.fieldErrors.year);
  const badLimit = await request(app.base, "/v1/goals?limit=101", { method: "GET", cookie: aliceCookie });
  assert.equal(badLimit.res.status, 422);
  assert.ok(badLimit.data.error.details.fieldErrors.limit);
  const badCursor = await request(app.base, "/v1/goals?cursor=nope", { method: "GET", cookie: aliceCookie });
  assert.equal(badCursor.res.status, 422);
  assert.ok(badCursor.data.error.details.fieldErrors.cursor);

  // Goal detail, update, archive/unarchive.
  const detailA = await request(app.base, `/v1/goals/${goalA.id}`, { method: "GET", cookie: aliceCookie });
  assert.equal(detailA.res.status, 200);
  assert.equal(detailA.data.goal.id, goalA.id);
  assert.equal(detailA.data.goal.habits.length, 1);
  assert.equal(detailA.data.goal.habits[0].currentSchedule.timesPerWeek, 7);
  assert.equal(detailA.data.goal.counts.checkIns, 1);
  assert.deepEqual(detailA.data.goal.milestones, []);
  assert.deepEqual(detailA.data.goal.tasks, []);

  const patchedA = await request(app.base, `/v1/goals/${goalA.id}`, {
    method: "PATCH",
    cookie: aliceCookie,
    headers: authHeaders,
    body: { title: " Read even more ", description: null },
  });
  assert.equal(patchedA.res.status, 200);
  assert.equal(patchedA.data.goal.title, "Read even more");
  assert.equal(patchedA.data.goal.description, null);
  const emptyGoalPatch = await request(app.base, `/v1/goals/${goalA.id}`, {
    method: "PATCH",
    cookie: aliceCookie,
    headers: authHeaders,
    body: {},
  });
  assert.equal(emptyGoalPatch.res.status, 422);
  assert.ok(emptyGoalPatch.data.error.details.fieldErrors.request);

  const archivedA = await request(app.base, `/v1/goals/${goalA.id}`, {
    method: "PATCH",
    cookie: aliceCookie,
    headers: authHeaders,
    body: { archived: true },
  });
  assert.equal(archivedA.res.status, 200);
  assert.ok(archivedA.data.goal.archivedAt);
  const activeAfterArchive = await request(app.base, "/v1/goals", { method: "GET", cookie: aliceCookie });
  assert.deepEqual(activeAfterArchive.data.items.map((g) => g.id), [goalB.id]);
  const archivedList = await request(app.base, "/v1/goals?archived=true", { method: "GET", cookie: aliceCookie });
  assert.deepEqual(archivedList.data.items.map((g) => g.id), [goalA.id]);
  const unarchivedA = await request(app.base, `/v1/goals/${goalA.id}`, {
    method: "PATCH",
    cookie: aliceCookie,
    headers: authHeaders,
    body: { archived: false },
  });
  assert.equal(unarchivedA.data.goal.archivedAt, null);
  assert.equal((await request(app.base, "/v1/goals", { method: "GET", cookie: aliceCookie })).data.items.length, 2);

  // Milestones under goal A.
  const m1Res = await request(app.base, `/v1/goals/${goalA.id}/milestones`, {
    method: "POST",
    cookie: aliceCookie,
    headers: authHeaders,
    body: { title: "  First  ", description: "  Read one  ", dueDate: "2027-01-15" },
  });
  assert.equal(m1Res.res.status, 201);
  const m1 = m1Res.data.milestone;
  assert.equal(m1.title, "First");
  assert.equal(m1.description, "Read one");
  assert.equal(m1.dueDate, "2027-01-15");
  assert.equal(m1.position, 0);
  const m2Res = await request(app.base, `/v1/goals/${goalA.id}/milestones`, {
    method: "POST",
    cookie: aliceCookie,
    headers: authHeaders,
    body: { title: "Second" },
  });
  assert.equal(m2Res.data.milestone.position, 1);
  const m2 = m2Res.data.milestone;
  const m3Res = await request(app.base, `/v1/goals/${goalA.id}/milestones`, {
    method: "POST",
    cookie: aliceCookie,
    headers: authHeaders,
    body: { title: "Third", position: 5 },
  });
  assert.equal(m3Res.data.milestone.position, 5);
  const m3 = m3Res.data.milestone;

  const badMilestone = await request(app.base, `/v1/goals/${goalA.id}/milestones`, {
    method: "POST",
    cookie: aliceCookie,
    headers: authHeaders,
    body: { title: "Bad", dueDate: "2027-02-30" },
  });
  assert.equal(badMilestone.res.status, 422);
  assert.ok(badMilestone.data.error.details.fieldErrors.dueDate);

  let milestoneList = await request(app.base, `/v1/goals/${goalA.id}/milestones`, {
    method: "GET",
    cookie: aliceCookie,
  });
  assert.equal(milestoneList.res.status, 200);
  assert.deepEqual(milestoneList.data.milestones.map((m) => m.id), [m1.id, m2.id, m3.id]);
  const gotM1 = await request(app.base, `/v1/milestones/${m1.id}`, { method: "GET", cookie: aliceCookie });
  assert.equal(gotM1.res.status, 200);
  assert.equal(gotM1.data.milestone.title, "First");

  const completedM1 = await request(app.base, `/v1/milestones/${m1.id}`, {
    method: "PATCH",
    cookie: aliceCookie,
    headers: authHeaders,
    body: { title: "First edited", completed: true },
  });
  assert.equal(completedM1.res.status, 200);
  assert.equal(completedM1.data.milestone.title, "First edited");
  assert.ok(completedM1.data.milestone.completedAt);
  const completedAgain = await request(app.base, `/v1/milestones/${m1.id}`, {
    method: "PATCH",
    cookie: aliceCookie,
    headers: authHeaders,
    body: { completed: true },
  });
  assert.equal(completedAgain.data.milestone.completedAt, completedM1.data.milestone.completedAt);
  const clearedM1 = await request(app.base, `/v1/milestones/${m1.id}`, {
    method: "PATCH",
    cookie: aliceCookie,
    headers: authHeaders,
    body: { completed: false, description: null, dueDate: null },
  });
  assert.equal(clearedM1.data.milestone.completedAt, null);
  assert.equal(clearedM1.data.milestone.description, null);
  assert.equal(clearedM1.data.milestone.dueDate, null);
  const emptyMilestonePatch = await request(app.base, `/v1/milestones/${m1.id}`, {
    method: "PATCH",
    cookie: aliceCookie,
    headers: authHeaders,
    body: {},
  });
  assert.equal(emptyMilestonePatch.res.status, 422);
  assert.ok(emptyMilestonePatch.data.error.details.fieldErrors.request);

  const reorderRes = await request(app.base, `/v1/goals/${goalA.id}/milestones/order`, {
    method: "PUT",
    cookie: aliceCookie,
    headers: authHeaders,
    body: { milestoneIds: [m3.id, m1.id, m2.id] },
  });
  assert.equal(reorderRes.res.status, 200);
  assert.deepEqual(reorderRes.data.milestones.map((m) => m.id), [m3.id, m1.id, m2.id]);
  assert.deepEqual(reorderRes.data.milestones.map((m) => m.position), [0, 1, 2]);
  const badReorder = await request(app.base, `/v1/goals/${goalA.id}/milestones/order`, {
    method: "PUT",
    cookie: aliceCookie,
    headers: authHeaders,
    body: { milestoneIds: [m3.id, m1.id] },
  });
  assert.equal(badReorder.res.status, 422);
  assert.ok(badReorder.data.error.details.fieldErrors.milestoneIds);

  // Other-goal milestone (for cross-goal validation and delete cascade).
  const mOtherRes = await request(app.base, `/v1/goals/${goalB.id}/milestones`, {
    method: "POST",
    cookie: aliceCookie,
    headers: authHeaders,
    body: { title: "Other goal milestone" },
  });
  assert.equal(mOtherRes.res.status, 201);
  const mOther = mOtherRes.data.milestone;

  // Attach a habit and a task to m1, then delete m1 and verify unlink.
  const linkedHabitRes = await request(app.base, "/v1/habits", {
    method: "POST",
    cookie: aliceCookie,
    headers: authHeaders,
    body: { title: "Linked habit", goalId: goalA.id, milestoneId: m1.id, months: [{ description: "Linked" }] },
  });
  assert.equal(linkedHabitRes.res.status, 201);
  const linkedHabit = linkedHabitRes.data.habit;
  assert.equal(linkedHabit.milestoneId, m1.id);

  // Tasks under goal A.
  const todayDate = today;
  const overdueDay = addDays(todayDate, -2);
  const upcomingDay = addDays(todayDate, 2);

  const tOverdueRes = await request(app.base, `/v1/goals/${goalA.id}/tasks`, {
    method: "POST",
    cookie: aliceCookie,
    headers: authHeaders,
    body: { title: "  Overdue  ", dueDate: overdueDay, milestoneId: m1.id },
  });
  assert.equal(tOverdueRes.res.status, 201);
  const tOverdue = tOverdueRes.data.task;
  assert.equal(tOverdue.title, "Overdue");
  assert.equal(tOverdue.dueDate, overdueDay);
  assert.equal(tOverdue.milestoneId, m1.id);
  assert.equal(tOverdue.completedAt, null);

  const tTodayRes = await request(app.base, `/v1/goals/${goalA.id}/tasks`, {
    method: "POST",
    cookie: aliceCookie,
    headers: authHeaders,
    body: { title: "Today task", dueDate: todayDate },
  });
  const tToday = tTodayRes.data.task;
  const tUpcomingRes = await request(app.base, `/v1/goals/${goalA.id}/tasks`, {
    method: "POST",
    cookie: aliceCookie,
    headers: authHeaders,
    body: { title: "Upcoming task", dueDate: upcomingDay },
  });
  const tUpcoming = tUpcomingRes.data.task;
  const tLinkedRes = await request(app.base, `/v1/goals/${goalA.id}/tasks`, {
    method: "POST",
    cookie: aliceCookie,
    headers: authHeaders,
    body: { title: "Linked task", dueDate: addDays(todayDate, 3), milestoneId: m1.id },
  });
  const tLinked = tLinkedRes.data.task;
  const tNoneRes = await request(app.base, `/v1/goals/${goalA.id}/tasks`, {
    method: "POST",
    cookie: aliceCookie,
    headers: authHeaders,
    body: { title: "No date task" },
  });
  const tNone = tNoneRes.data.task;
  assert.equal(tNone.dueDate, null);
  assert.equal(tNone.milestoneId, null);

  // Cross-goal and validation errors.
  const crossGoalCreate = await request(app.base, `/v1/goals/${goalA.id}/tasks`, {
    method: "POST",
    cookie: aliceCookie,
    headers: authHeaders,
    body: { title: "Cross goal", milestoneId: mOther.id },
  });
  assert.equal(crossGoalCreate.res.status, 422);
  assert.ok(crossGoalCreate.data.error.details.fieldErrors.milestoneId);
  const crossGoalPatch = await request(app.base, `/v1/tasks/${tNone.id}`, {
    method: "PATCH",
    cookie: aliceCookie,
    headers: authHeaders,
    body: { milestoneId: mOther.id },
  });
  assert.equal(crossGoalPatch.res.status, 422);
  assert.ok(crossGoalPatch.data.error.details.fieldErrors.milestoneId);
  const badTask = await request(app.base, `/v1/goals/${goalA.id}/tasks`, {
    method: "POST",
    cookie: aliceCookie,
    headers: authHeaders,
    body: { title: "", dueDate: "2027-02-30" },
  });
  assert.equal(badTask.res.status, 422);
  assert.ok(badTask.data.error.details.fieldErrors.title);
  assert.ok(badTask.data.error.details.fieldErrors.dueDate);

  // Default ordering: open before completed, due ascending with null last.
  const initialTasks = await request(app.base, `/v1/goals/${goalA.id}/tasks`, { method: "GET", cookie: aliceCookie });
  assert.equal(initialTasks.res.status, 200);
  assert.deepEqual(
    initialTasks.data.items.map((task) => task.id),
    [tOverdue.id, tToday.id, tUpcoming.id, tLinked.id, tNone.id],
  );
  assert.equal(initialTasks.data.nextCursor, null);

  // Complete tToday and verify status/order changes.
  const completedToday = await request(app.base, `/v1/tasks/${tToday.id}`, {
    method: "PATCH",
    cookie: aliceCookie,
    headers: authHeaders,
    body: { completed: true },
  });
  assert.equal(completedToday.res.status, 200);
  assert.ok(completedToday.data.task.completedAt);
  const completedAgainToday = await request(app.base, `/v1/tasks/${tToday.id}`, {
    method: "PATCH",
    cookie: aliceCookie,
    headers: authHeaders,
    body: { completed: true },
  });
  assert.equal(completedAgainToday.data.task.completedAt, completedToday.data.task.completedAt);

  const afterComplete = await request(app.base, `/v1/goals/${goalA.id}/tasks`, { method: "GET", cookie: aliceCookie });
  assert.deepEqual(
    afterComplete.data.items.map((task) => task.id),
    [tOverdue.id, tUpcoming.id, tLinked.id, tNone.id, tToday.id],
  );

  // Filters.
  const openTasks = await request(app.base, `/v1/goals/${goalA.id}/tasks?status=open`, {
    method: "GET",
    cookie: aliceCookie,
  });
  assert.deepEqual(openTasks.data.items.map((task) => task.id), [tOverdue.id, tUpcoming.id, tLinked.id, tNone.id]);
  const completedTasks = await request(app.base, `/v1/goals/${goalA.id}/tasks?status=completed`, {
    method: "GET",
    cookie: aliceCookie,
  });
  assert.deepEqual(completedTasks.data.items.map((task) => task.id), [tToday.id]);
  const overdueTasks = await request(app.base, `/v1/goals/${goalA.id}/tasks?due=overdue`, {
    method: "GET",
    cookie: aliceCookie,
  });
  assert.deepEqual(overdueTasks.data.items.map((task) => task.id), [tOverdue.id]);
  const dueTodayTasks = await request(app.base, `/v1/goals/${goalA.id}/tasks?due=due_today`, {
    method: "GET",
    cookie: aliceCookie,
  });
  assert.deepEqual(dueTodayTasks.data.items.map((task) => task.id), [tToday.id]);
  const upcomingTasks = await request(app.base, `/v1/goals/${goalA.id}/tasks?due=upcoming`, {
    method: "GET",
    cookie: aliceCookie,
  });
  assert.deepEqual(upcomingTasks.data.items.map((task) => task.id), [tUpcoming.id, tLinked.id]);
  const noDateTasks = await request(app.base, `/v1/goals/${goalA.id}/tasks?due=none`, {
    method: "GET",
    cookie: aliceCookie,
  });
  assert.deepEqual(noDateTasks.data.items.map((task) => task.id), [tNone.id]);
  const byMilestoneTasks = await request(app.base, `/v1/goals/${goalA.id}/tasks?milestoneId=${m1.id}`, {
    method: "GET",
    cookie: aliceCookie,
  });
  assert.deepEqual(byMilestoneTasks.data.items.map((task) => task.id), [tOverdue.id, tLinked.id]);

  // Task pagination and query validation.
  const taskPage1 = await request(app.base, `/v1/goals/${goalA.id}/tasks?limit=2`, {
    method: "GET",
    cookie: aliceCookie,
  });
  assert.deepEqual(taskPage1.data.items.map((task) => task.id), [tOverdue.id, tUpcoming.id]);
  assert.ok(taskPage1.data.nextCursor);
  const taskPage2 = await request(app.base, `/v1/goals/${goalA.id}/tasks?limit=2&cursor=${taskPage1.data.nextCursor}`, {
    method: "GET",
    cookie: aliceCookie,
  });
  assert.deepEqual(taskPage2.data.items.map((task) => task.id), [tLinked.id, tNone.id]);
  const taskPage3 = await request(app.base, `/v1/goals/${goalA.id}/tasks?limit=2&cursor=${taskPage2.data.nextCursor}`, {
    method: "GET",
    cookie: aliceCookie,
  });
  assert.deepEqual(taskPage3.data.items.map((task) => task.id), [tToday.id]);
  assert.equal(taskPage3.data.nextCursor, null);
  for (const query of ["status=closed", "due=soon", "milestoneId=0"]) {
    const badQuery = await request(app.base, `/v1/goals/${goalA.id}/tasks?${query}`, {
      method: "GET",
      cookie: aliceCookie,
    });
    assert.equal(badQuery.res.status, 422, query);
    assert.equal(badQuery.data.error.code, "validation_error", query);
  }

  // Task get/update/unlink/delete and validation.
  const gotTask = await request(app.base, `/v1/tasks/${tNone.id}`, { method: "GET", cookie: aliceCookie });
  assert.equal(gotTask.res.status, 200);
  assert.equal(gotTask.data.task.title, "No date task");
  const editedNone = await request(app.base, `/v1/tasks/${tNone.id}`, {
    method: "PATCH",
    cookie: aliceCookie,
    headers: authHeaders,
    body: { title: "  Renamed task  ", dueDate: todayDate, milestoneId: m1.id },
  });
  assert.equal(editedNone.res.status, 200);
  assert.equal(editedNone.data.task.title, "Renamed task");
  assert.equal(editedNone.data.task.dueDate, todayDate);
  assert.equal(editedNone.data.task.milestoneId, m1.id);
  const clearedTask = await request(app.base, `/v1/tasks/${tNone.id}`, {
    method: "PATCH",
    cookie: aliceCookie,
    headers: authHeaders,
    body: { dueDate: null, milestoneId: null, completed: true },
  });
  assert.equal(clearedTask.res.status, 200);
  assert.equal(clearedTask.data.task.dueDate, null);
  assert.equal(clearedTask.data.task.milestoneId, null);
  assert.ok(clearedTask.data.task.completedAt);
  const reopenedTask = await request(app.base, `/v1/tasks/${tNone.id}`, {
    method: "PATCH",
    cookie: aliceCookie,
    headers: authHeaders,
    body: { completed: false },
  });
  assert.equal(reopenedTask.data.task.completedAt, null);
  const emptyTaskPatch = await request(app.base, `/v1/tasks/${tNone.id}`, {
    method: "PATCH",
    cookie: aliceCookie,
    headers: authHeaders,
    body: {},
  });
  assert.equal(emptyTaskPatch.res.status, 422);
  assert.ok(emptyTaskPatch.data.error.details.fieldErrors.request);
  const badTaskPatch = await request(app.base, `/v1/tasks/${tNone.id}`, {
    method: "PATCH",
    cookie: aliceCookie,
    headers: authHeaders,
    body: { title: "   ", dueDate: "not-a-date" },
  });
  assert.equal(badTaskPatch.res.status, 422);
  assert.ok(badTaskPatch.data.error.details.fieldErrors.title);
  assert.ok(badTaskPatch.data.error.details.fieldErrors.dueDate);

  // Delete m1: its habit and tasks remain under the goal with milestoneId null.
  const deleteM1 = await request(app.base, `/v1/milestones/${m1.id}`, {
    method: "DELETE",
    cookie: aliceCookie,
    headers: authHeaders,
  });
  assert.equal(deleteM1.res.status, 200);
  assert.equal(deleteM1.data.message, "Milestone deleted.");
  assert.equal((await request(app.base, `/v1/milestones/${m1.id}`, { method: "GET", cookie: aliceCookie })).res.status, 404);
  const unlinkedTask = await request(app.base, `/v1/tasks/${tLinked.id}`, { method: "GET", cookie: aliceCookie });
  assert.equal(unlinkedTask.data.task.milestoneId, null);
  assert.equal(unlinkedTask.data.task.goalId, goalA.id);
  const unlinkedHabit = await request(app.base, `/v1/habits/${linkedHabit.id}`, { method: "GET", cookie: aliceCookie });
  assert.equal(unlinkedHabit.data.habit.milestoneId, null);
  assert.equal(unlinkedHabit.data.habit.goalId, goalA.id);
  milestoneList = await request(app.base, `/v1/goals/${goalA.id}/milestones`, {
    method: "GET",
    cookie: aliceCookie,
  });
  assert.deepEqual(milestoneList.data.milestones.map((m) => m.id), [m3.id, m2.id]);
  const reorderRest = await request(app.base, `/v1/goals/${goalA.id}/milestones/order`, {
    method: "PUT",
    cookie: aliceCookie,
    headers: authHeaders,
    body: { milestoneIds: [m2.id, m3.id] },
  });
  assert.deepEqual(reorderRest.data.milestones.map((m) => m.position), [0, 1]);

  // Delete a task.
  const removedTask = await request(app.base, `/v1/tasks/${tNone.id}`, {
    method: "DELETE",
    cookie: aliceCookie,
    headers: authHeaders,
  });
  assert.equal(removedTask.res.status, 200);
  assert.equal(removedTask.data.message, "Task deleted.");
  assert.equal((await request(app.base, `/v1/tasks/${tNone.id}`, { method: "GET", cookie: aliceCookie })).res.status, 404);

  // Cross-account isolation returns 404 on every planning resource.
  for (const [path, method, body] of [
    [`/v1/goals/${goalA.id}`, "GET"],
    [`/v1/goals/${goalA.id}`, "PATCH", { title: "Bob" }],
    [`/v1/goals/${goalA.id}`, "DELETE"],
    [`/v1/goals/${goalA.id}/milestones`, "GET"],
    [`/v1/goals/${goalA.id}/milestones`, "POST", { title: "Bob m" }],
    [`/v1/goals/${goalA.id}/milestones/order`, "PUT", { milestoneIds: [] }],
    [`/v1/milestones/${m2.id}`, "GET"],
    [`/v1/milestones/${m2.id}`, "PATCH", { title: "Bob" }],
    [`/v1/milestones/${m2.id}`, "DELETE"],
    [`/v1/goals/${goalA.id}/tasks`, "GET"],
    [`/v1/goals/${goalA.id}/tasks`, "POST", { title: "Bob t" }],
    [`/v1/tasks/${tOverdue.id}`, "GET"],
    [`/v1/tasks/${tOverdue.id}`, "PATCH", { title: "Bob" }],
    [`/v1/tasks/${tOverdue.id}`, "DELETE"],
  ]) {
    const res = await request(app.base, path, {
      method,
      cookie: bobCookie,
      ...(method !== "GET" ? { headers: authHeaders } : {}),
      ...(body ? { body } : {}),
    });
    assert.equal(res.res.status, 404, `${method} ${path}`);
  }
  assert.deepEqual((await request(app.base, "/v1/goals", { method: "GET", cookie: bobCookie })).data.items, []);

  // Deleting goal B cascades its milestones; history of goal A remains.
  const removedGoal = await request(app.base, `/v1/goals/${goalB.id}`, {
    method: "DELETE",
    cookie: aliceCookie,
    headers: authHeaders,
  });
  assert.equal(removedGoal.res.status, 200);
  assert.equal(removedGoal.data.message, "Goal deleted.");
  assert.equal((await request(app.base, `/v1/goals/${goalB.id}`, { method: "GET", cookie: aliceCookie })).res.status, 404);
  assert.equal((await request(app.base, `/v1/milestones/${mOther.id}`, { method: "GET", cookie: aliceCookie })).res.status, 404);
  assert.equal((await request(app.base, `/v1/goals/${goalA.id}`, { method: "GET", cookie: aliceCookie })).res.status, 200);
});

test("journal API: daily entries, month browse, validation, ownership and Today integration", async (t) => {
  const app = await start();
  t.after(() => app.close());

  for (const [path, method] of [
    ["/v1/journal", "GET"],
    ["/v1/journal", "PUT"],
    ["/v1/journal/2026-12-21", "GET"],
    ["/v1/journal/2026-12-21", "PUT"],
    ["/v1/journal/2026-12-21", "DELETE"],
  ]) {
    assert.equal((await request(app.base, path, { method })).res.status, 401, `${method} ${path}`);
  }

  await request(app.base, "/v1/auth/register", { body: { email: "alice@example.com", password: PASSWORD } });
  await request(app.base, "/v1/auth/register", { body: { email: "bob@example.com", password: PASSWORD } });
  const aliceCookie = await loginAs(app.base, "alice@example.com");
  const bobCookie = await loginAs(app.base, "bob@example.com");
  const authHeaders = { origin: ORIGIN };

  const today = appDay(new Date(), "Africa/Douala");
  const currentMonth = today.slice(0, 7);
  const pastDay = addDays(today, -1);

  const emptyMonth = await request(app.base, "/v1/journal", { method: "GET", cookie: aliceCookie });
  assert.equal(emptyMonth.res.status, 200);
  assert.deepEqual(emptyMonth.data, { month: currentMonth, entries: [] });
  const missing = await request(app.base, `/v1/journal/${today}`, { method: "GET", cookie: aliceCookie });
  assert.equal(missing.res.status, 200);
  assert.deepEqual(missing.data, { entry: null });

  const bodyText = "  Line one\nLine two  ";
  const created = await request(app.base, `/v1/journal/${today}`, {
    method: "PUT",
    cookie: aliceCookie,
    headers: authHeaders,
    body: { body: bodyText },
  });
  assert.equal(created.res.status, 200);
  assert.equal(created.data.entry.day, today);
  assert.equal(created.data.entry.body, bodyText);
  assert.ok(created.data.entry.createdAt);
  const createdAt = created.data.entry.createdAt;

  const updated = await request(app.base, `/v1/journal/${today}`, {
    method: "PUT",
    cookie: aliceCookie,
    headers: authHeaders,
    body: { body: "Updated note" },
  });
  assert.equal(updated.res.status, 200);
  assert.equal(updated.data.entry.body, "Updated note");
  assert.equal(updated.data.entry.createdAt, createdAt);

  // PUT /v1/journal defaults the day to the current diary day.
  const defaultDay = await request(app.base, "/v1/journal", {
    method: "PUT",
    cookie: aliceCookie,
    headers: authHeaders,
    body: { body: "Today's default-day note" },
  });
  assert.equal(defaultDay.res.status, 200);
  assert.equal(defaultDay.data.entry.day, today);
  assert.equal(defaultDay.data.entry.body, "Today's default-day note");

  const past = await request(app.base, `/v1/journal/${pastDay}`, {
    method: "PUT",
    cookie: aliceCookie,
    headers: authHeaders,
    body: { body: "Backfilled note" },
  });
  assert.equal(past.res.status, 200);
  assert.equal(past.data.entry.day, pastDay);

  const expectedByMonth = new Map();
  for (const day of [pastDay, today]) {
    const month = day.slice(0, 7);
    if (!expectedByMonth.has(month)) expectedByMonth.set(month, []);
    expectedByMonth.get(month).push(day);
  }
  for (const [month, days] of expectedByMonth) {
    const listed = await request(app.base, `/v1/journal?month=${month}`, { method: "GET", cookie: aliceCookie });
    assert.equal(listed.res.status, 200);
    assert.equal(listed.data.month, month);
    assert.deepEqual(listed.data.entries.map((entry) => entry.day), days.sort());
  }

  const futureDay = addDays(today, 2);
  const futurePut = await request(app.base, `/v1/journal/${futureDay}`, {
    method: "PUT",
    cookie: aliceCookie,
    headers: authHeaders,
    body: { body: "Future" },
  });
  assert.equal(futurePut.res.status, 422);
  assert.equal(futurePut.data.error.code, "journal_day_in_future");
  const futureGet = await request(app.base, `/v1/journal/${futureDay}`, { method: "GET", cookie: aliceCookie });
  assert.equal(futureGet.res.status, 422);
  assert.equal(futureGet.data.error.code, "journal_day_in_future");

  // Validation errors use fieldErrors.
  for (const [body, field] of [
    [{}, "body"],
    [{ body: 123 }, "body"],
    [{ body: "x".repeat(20001) }, "body"],
  ]) {
    const res = await request(app.base, `/v1/journal/${today}`, {
      method: "PUT",
      cookie: aliceCookie,
      headers: authHeaders,
      body,
    });
    assert.equal(res.res.status, 422);
    assert.equal(res.data.error.code, "validation_error");
    assert.ok(res.data.error.details.fieldErrors[field], `${field} should be reported`);
  }
  const badDay = await request(app.base, "/v1/journal/2026-02-30", { method: "GET", cookie: aliceCookie });
  assert.equal(badDay.res.status, 422);
  assert.ok(badDay.data.error.details.fieldErrors.day);
  const badMonth = await request(app.base, "/v1/journal?month=2026-13", { method: "GET", cookie: aliceCookie });
  assert.equal(badMonth.res.status, 422);
  assert.ok(badMonth.data.error.details.fieldErrors.month);

  // Whitespace-only body deletes an existing entry; explicit delete returns 404 afterwards.
  const cleared = await request(app.base, `/v1/journal/${pastDay}`, {
    method: "PUT",
    cookie: aliceCookie,
    headers: authHeaders,
    body: { body: "   \n " },
  });
  assert.equal(cleared.res.status, 200);
  assert.deepEqual(cleared.data, { entry: null });
  assert.deepEqual(
    (await request(app.base, `/v1/journal/${pastDay}`, { method: "GET", cookie: aliceCookie })).data,
    { entry: null },
  );
  const deleted = await request(app.base, `/v1/journal/${today}`, {
    method: "DELETE",
    cookie: aliceCookie,
    headers: authHeaders,
  });
  assert.equal(deleted.res.status, 200);
  assert.equal(deleted.data.message, "Journal entry deleted.");
  const deletedAgain = await request(app.base, `/v1/journal/${today}`, {
    method: "DELETE",
    cookie: aliceCookie,
    headers: authHeaders,
  });
  assert.equal(deletedAgain.res.status, 404);

  // Ownership: Bob sees only his own journal.
  await request(app.base, `/v1/journal/${pastDay}`, {
    method: "PUT",
    cookie: aliceCookie,
    headers: authHeaders,
    body: { body: "Alice private note" },
  });
  const bobGet = await request(app.base, `/v1/journal/${pastDay}`, { method: "GET", cookie: bobCookie });
  assert.equal(bobGet.res.status, 200);
  assert.deepEqual(bobGet.data, { entry: null });
  const bobMonth = await request(app.base, `/v1/journal?month=${pastDay.slice(0, 7)}`, { method: "GET", cookie: bobCookie });
  assert.deepEqual(bobMonth.data.entries, []);
  const bobDelete = await request(app.base, `/v1/journal/${pastDay}`, {
    method: "DELETE",
    cookie: bobCookie,
    headers: authHeaders,
  });
  assert.equal(bobDelete.res.status, 404);
  await request(app.base, `/v1/journal/${pastDay}`, {
    method: "PUT",
    cookie: bobCookie,
    headers: authHeaders,
    body: { body: "Bob note" },
  });
  assert.equal(
    (await request(app.base, `/v1/journal/${pastDay}`, { method: "GET", cookie: aliceCookie })).data.entry.body,
    "Alice private note",
  );

  // Today exposes today's entry, due/overdue tasks and milestone highlights.
  await request(app.base, `/v1/journal/${today}`, {
    method: "PUT",
    cookie: aliceCookie,
    headers: authHeaders,
    body: { body: "Today's note" },
  });
  const goal = (await request(app.base, "/v1/goals", {
    method: "POST",
    cookie: aliceCookie,
    headers: authHeaders,
    body: { title: "Read more books" },
  })).data.goal;
  const msToday = (await request(app.base, `/v1/goals/${goal.id}/milestones`, {
    method: "POST",
    cookie: aliceCookie,
    headers: authHeaders,
    body: { title: "Start chapter one", dueDate: today },
  })).data.milestone;
  const taskToday = (await request(app.base, `/v1/goals/${goal.id}/tasks`, {
    method: "POST",
    cookie: aliceCookie,
    headers: authHeaders,
    body: { title: "Read chapter one", dueDate: today, milestoneId: msToday.id },
  })).data.task;
  await request(app.base, `/v1/goals/${goal.id}/tasks`, {
    method: "POST",
    cookie: aliceCookie,
    headers: authHeaders,
    body: { title: "Future task", dueDate: addDays(today, 3) },
  });

  const todayView = await request(app.base, "/v1/today", { method: "GET", cookie: aliceCookie });
  assert.equal(todayView.res.status, 200);
  assert.equal(todayView.data.journalEntry.day, today);
  assert.equal(todayView.data.journalEntry.body, "Today's note");
  assert.deepEqual(todayView.data.tasks.map((task) => task.id), [taskToday.id]);
  assert.equal(todayView.data.tasks[0].goalTitle, "Read more books");
  assert.equal(todayView.data.tasks[0].milestoneTitle, "Start chapter one");
  assert.deepEqual(todayView.data.highlights.milestones, {
    total: 1,
    completed: 0,
    overdue: [],
    dueToday: [{
      id: msToday.id,
      goalId: goal.id,
      goalTitle: "Read more books",
      title: "Start chapter one",
      description: null,
      dueDate: today,
    }],
    upcoming: [],
  });
});

test("AI suggestions API: proposals only, validation, ownership, limits and kill switch", async (t) => {
  const provider = createFakeAiProvider((request) => {
    if (request.kind === "plan_goal") {
      return suggestionsResponse({
        milestones: [
          { title: "Half marathon", description: "Build up to 21 km" },
          { title: "   " },
        ],
        habits: [
          { title: "Morning run", unit: "km", targetAmount: 5, timesPerWeek: 3 },
          { title: "Broken", unit: "km", targetAmount: null, timesPerWeek: 3 },
        ],
        extra: "ignored",
      }, { model: "test-model", inputTokens: 100, outputTokens: 50 });
    }
    if (request.kind === "break_down_milestone") {
      return suggestionsResponse({
        tasks: [{ title: "Book a gait analysis" }],
        habits: [],
      }, { model: "test-model", inputTokens: 90, outputTokens: 30 });
    }
    return suggestionsResponse({
      habits: [{ title: "Evening stretch", unit: "min", targetAmount: 10, timesPerWeek: 5 }],
    }, { model: "test-model", inputTokens: 80, outputTokens: 20 });
  });

  const app = await start({
    aiProvider: provider,
    env: {
      AI_ENABLED: true,
      AI_MODEL: "test-model",
      AI_USER_LIMIT_PER_MINUTE: 3,
      AI_USER_LIMIT_PER_DAY: 20,
    },
  });
  t.after(() => app.close());

  // Authentication is required.
  const unauth = await request(app.base, "/v1/ai/suggestions", {
    body: { kind: "plan_goal", goalId: 1 },
  });
  assert.equal(unauth.res.status, 401);

  await request(app.base, "/v1/auth/register", { body: { email: "alice@example.com", password: PASSWORD } });
  await request(app.base, "/v1/auth/register", { body: { email: "bob@example.com", password: PASSWORD } });
  const aliceCookie = await loginAs(app.base, "alice@example.com");
  const bobCookie = await loginAs(app.base, "bob@example.com");
  const headers = { origin: ORIGIN };
  const today = appDay(new Date(), "Africa/Douala");
  const year = Number(today.slice(0, 4));

  const goalRes = await request(app.base, "/v1/goals", {
    cookie: aliceCookie,
    headers,
    body: { title: "Run a half marathon", description: "Build up slowly", year },
  });
  assert.equal(goalRes.res.status, 201);
  const goal = goalRes.data.goal;
  const milestoneRes = await request(app.base, `/v1/goals/${goal.id}/milestones`, {
    cookie: aliceCookie,
    headers,
    body: { title: "Run 10 km", description: "By spring", dueDate: `${year}-06-30` },
  });
  assert.equal(milestoneRes.res.status, 201);
  const milestone = milestoneRes.data.milestone;

  const bobGoalRes = await request(app.base, "/v1/goals", {
    cookie: bobCookie,
    headers,
    body: { title: "Bob's private goal", description: "Bob's secret plan", year },
  });
  assert.equal(bobGoalRes.res.status, 201);
  const bobGoal = bobGoalRes.data.goal;
  const bobMilestoneRes = await request(app.base, `/v1/goals/${bobGoal.id}/milestones`, {
    cookie: bobCookie,
    headers,
    body: { title: "Bob's milestone" },
  });
  const bobMilestone = bobMilestoneRes.data.milestone;

  // Journal content exists but must never be transmitted to the provider.
  const journalRes = await request(app.base, "/v1/journal", {
    method: "PUT",
    cookie: aliceCookie,
    headers,
    body: { body: "SECRET JOURNAL ENTRY about alice" },
  });
  assert.equal(journalRes.res.status, 200);

  // Validation and CSRF.
  for (const [body, field] of [
    [{ goalId: goal.id }, "kind"],
    [{ kind: "bogus", goalId: goal.id }, "kind"],
    [{ kind: "plan_goal" }, "goalId"],
    [{ kind: "plan_goal", goalId: 0 }, "goalId"],
    [{ kind: "break_down_milestone", goalId: goal.id }, "milestoneId"],
    [{ kind: "break_down_milestone", goalId: goal.id, milestoneId: "x" }, "milestoneId"],
  ]) {
    const res = await request(app.base, "/v1/ai/suggestions", { cookie: aliceCookie, headers, body });
    assert.equal(res.res.status, 422, JSON.stringify(body));
    assert.equal(res.data.error.code, "validation_error");
    assert.ok(res.data.error.details.fieldErrors[field], `${field} for ${JSON.stringify(body)}`);
  }
  assert.equal(provider.calls.length, 0);

  const csrf = await request(app.base, "/v1/ai/suggestions", {
    cookie: aliceCookie,
    headers: { origin: "https://evil.example" },
    body: { kind: "plan_goal", goalId: goal.id },
  });
  assert.equal(csrf.res.status, 403);
  assert.equal(csrf.data.error.code, "csrf_failed");

  // Ownership: another account's goal or milestone looks missing.
  for (const body of [
    { kind: "plan_goal", goalId: bobGoal.id },
    { kind: "suggest_habits", goalId: bobGoal.id },
    { kind: "break_down_milestone", goalId: goal.id, milestoneId: bobMilestone.id },
    { kind: "break_down_milestone", goalId: bobGoal.id, milestoneId: bobMilestone.id },
  ]) {
    const res = await request(app.base, "/v1/ai/suggestions", { cookie: aliceCookie, headers, body });
    assert.equal(res.res.status, 404, JSON.stringify(body));
    assert.equal(res.data.error.code, "not_found");
  }
  assert.equal(provider.calls.length, 0);

  // plan_goal returns sanitized proposals only.
  const planRes = await request(app.base, "/v1/ai/suggestions", {
    cookie: aliceCookie,
    headers,
    body: { kind: "plan_goal", goalId: goal.id },
  });
  assert.equal(planRes.res.status, 200);
  assert.deepEqual(planRes.data, {
    kind: "plan_goal",
    suggestions: {
      milestones: [{ title: "Half marathon", description: "Build up to 21 km" }],
      habits: [{ title: "Morning run", unit: "km", targetAmount: 5, timesPerWeek: 3 }],
    },
  });
  // Nothing was created by the proposal.
  assert.equal(app.habitRepo.goals.size, 2); // alice's and bob's goals
  assert.equal(app.habitRepo.milestones.size, 2);
  assert.equal(app.habitRepo.habits.size, 0);
  assert.equal(app.habitRepo.tasks.size, 0);

  // The prompt carried only the minimal goal context: no email, name or journal text.
  assert.equal(provider.calls.length, 1);
  const planCall = provider.calls[0];
  assert.match(planCall.user, /"title":"Run a half marathon"/);
  assert.match(planCall.user, /"description":"Build up slowly"/);
  assert.match(planCall.system, /untrusted/i);
  assert.doesNotMatch(planCall.user, /alice@example\.com|bob@example\.com|SECRET JOURNAL ENTRY|Bob's/i);

  // break_down_milestone sends the milestone fields and returns tasks/habits.
  const breakdownRes = await request(app.base, "/v1/ai/suggestions", {
    cookie: aliceCookie,
    headers,
    body: { kind: "break_down_milestone", goalId: goal.id, milestoneId: milestone.id },
  });
  assert.equal(breakdownRes.res.status, 200);
  assert.deepEqual(breakdownRes.data, {
    kind: "break_down_milestone",
    suggestions: {
      tasks: [{ title: "Book a gait analysis" }],
      habits: [],
    },
  });
  assert.equal(provider.calls.length, 2);
  const breakdownCall = provider.calls[1];
  assert.match(breakdownCall.user, /"title":"Run 10 km"/);
  assert.match(breakdownCall.user, /"description":"By spring"/);
  assert.match(breakdownCall.user, new RegExp(`"dueDate":"${year}-06-30"`));
  assert.doesNotMatch(breakdownCall.user, /alice@example\.com/);

  // suggest_habits is the third call this minute.
  const habitsRes = await request(app.base, "/v1/ai/suggestions", {
    cookie: aliceCookie,
    headers,
    body: { kind: "suggest_habits", goalId: goal.id },
  });
  assert.equal(habitsRes.res.status, 200);
  assert.deepEqual(habitsRes.data, {
    kind: "suggest_habits",
    suggestions: {
      habits: [{ title: "Evening stretch", unit: "min", targetAmount: 10, timesPerWeek: 5 }],
    },
  });

  // Every provider call is logged with usage; cost is 0 on the free price table.
  assert.equal(app.aiRequestRepo.rows.size, 3);
  const rows = [...app.aiRequestRepo.rows.values()];
  assert.deepEqual(rows.map((r) => r.kind), ["plan_goal", "break_down_milestone", "suggest_habits"]);
  assert.deepEqual(rows.map((r) => r.model), ["test-model", "test-model", "test-model"]);
  assert.deepEqual(rows.map((r) => [r.inputTokens, r.outputTokens, r.costUsd]), [
    [100, 50, 0],
    [90, 30, 0],
    [80, 20, 0],
  ]);

  // Fourth request within the minute hits the per-user limit.
  const limited = await request(app.base, "/v1/ai/suggestions", {
    cookie: aliceCookie,
    headers,
    body: { kind: "plan_goal", goalId: goal.id },
  });
  assert.equal(limited.res.status, 429);
  assert.equal(limited.data.error.code, "ai_rate_limited");
  assert.equal(limited.data.error.details.window, "minute");
  assert.equal(limited.res.headers.get("retry-after"), "60");
  assert.equal(provider.calls.length, 3);

  // Kill switch: disabled by default, returns 503 and leaves non-AI features working.
  const disabledProvider = createFakeAiProvider(() => suggestionsResponse({ habits: [] }));
  const disabled = await start({ aiProvider: disabledProvider });
  t.after(() => disabled.close());
  await request(disabled.base, "/v1/auth/register", { body: { email: "carol@example.com", password: PASSWORD } });
  const carolCookie = await loginAs(disabled.base, "carol@example.com");
  const disabledRes = await request(disabled.base, "/v1/ai/suggestions", {
    cookie: carolCookie,
    headers,
    body: { kind: "plan_goal", goalId: 1 },
  });
  assert.equal(disabledRes.res.status, 503);
  assert.equal(disabledRes.data.error.code, "ai_disabled");
  assert.equal(disabledProvider.calls.length, 0);
  assert.equal(disabled.aiRequestRepo.rows.size, 0);
  const nonAi = await request(disabled.base, "/v1/goals", { method: "GET", cookie: carolCookie });
  assert.equal(nonAi.res.status, 200);
});

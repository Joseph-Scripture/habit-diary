import test from "node:test";
import assert from "node:assert/strict";
import { createApp } from "../src/app.js";
import { NotificationService } from "../src/services/notification.service.js";
import { FakeAuthRepo, createFakeMailer, testEnv, stubDb } from "./helpers/fake-auth-repo.js";
import { FakeNotificationRepo } from "./helpers/fake-feature-repos.js";

const ORIGIN = "http://localhost:5173";
const PUSH_ENV = {
  ...testEnv,
  PUSH_ENABLED: true,
  VAPID_PUBLIC_KEY: "test-public-key",
  VAPID_PRIVATE_KEY: "test-private-key",
  VAPID_SUBJECT: "mailto:alerts@example.com",
  PUSH_DISPATCH_WINDOW_SECONDS: 90,
};

async function setup() {
  const authRepo = new FakeAuthRepo();
  await authRepo.createUser({ email: "alice@example.com", name: "Alice", passwordHash: "hash" });
  const user = await authRepo.findUserByEmail("alice@example.com");
  const session = await authRepo.createSession({
    userId: user.id,
    tokenHash: "a".repeat(64),
    expiresAt: new Date(Date.now() + 86400000),
    userAgent: "Test browser",
  });
  const repo = new FakeNotificationRepo();
  const sent = [];
  const sender = {
    mode: "ok",
    async sendNotification(subscription, payload) {
      sent.push({ subscription, payload });
      if (sender.mode === "gone") {
        const err = new Error("gone");
        err.statusCode = 410;
        throw err;
      }
      if (sender.mode === "error") {
        const err = new Error("temporary");
        err.statusCode = 500;
        throw err;
      }
    },
  };
  let pending = 0;
  const todayService = {
    async getToday() {
      return {
        habits: Array.from({ length: pending }, () => ({ todayCheckIn: null })),
      };
    },
  };
  const mailer = createFakeMailer();
  const service = new NotificationService(repo, authRepo, todayService, sender, PUSH_ENV, { mailer });
  return {
    authRepo,
    user,
    session,
    repo,
    sender,
    sent,
    mailer,
    service,
    setPending: (n) => { pending = n; },
  };
}

function dueEmail(overrides = {}) {
  return {
    userId: overrides.userId,
    email: overrides.email || "alice@example.com",
    name: overrides.name ?? "Alice",
    locale: overrides.locale || "en",
    timezone: "Africa/Douala",
    kind: overrides.kind || "daily_reminder",
    periodKey: overrides.periodKey || "2026-12-28",
    scheduledFor: new Date("2026-12-28T08:00:00.000Z"),
  };
}

function dueDaily(overrides = {}) {
  return {
    userId: overrides.userId,
    locale: overrides.locale || "en",
    timezone: "Africa/Douala",
    kind: overrides.kind || "daily_reminder",
    periodKey: overrides.periodKey || "2026-12-28",
    scheduledFor: new Date("2026-12-28T08:00:00.000Z"),
  };
}

test("NotificationService returns defaults, validates and persists preferences", async () => {
  const { user, service } = await setup();

  const initial = await service.getState(user.id);
  assert.equal(initial.pushEnabled, true);
  assert.equal(initial.publicKey, "test-public-key");
  assert.deepEqual(initial.preferences, {
    dailyReminderEnabled: false,
    dailyReminderTime: "09:00",
    weeklyReviewEnabled: false,
    weeklyReviewDay: 7,
    weeklyReviewTime: "10:00",
  });
  assert.deepEqual(initial.subscriptions, []);

  const updated = await service.updatePreferences(user.id, {
    dailyReminderEnabled: true,
    dailyReminderTime: "07:30",
    weeklyReviewEnabled: true,
    weeklyReviewDay: 1,
    weeklyReviewTime: "18:05",
  });
  assert.deepEqual(updated, {
    dailyReminderEnabled: true,
    dailyReminderTime: "07:30",
    weeklyReviewEnabled: true,
    weeklyReviewDay: 1,
    weeklyReviewTime: "18:05",
  });

  for (const bad of [
    { dailyReminderTime: "24:00" },
    { dailyReminderTime: "7:30" },
    { weeklyReviewDay: 0 },
    { weeklyReviewDay: 8 },
    { weeklyReviewDay: 1.5 },
    { dailyReminderEnabled: "yes" },
    {},
    { unknown: true },
  ]) {
    await assert.rejects(
      service.updatePreferences(user.id, bad),
      (err) => err.statusCode === 422 && err.code === "validation_error",
    );
  }
});

test("NotificationService registers subscriptions tied to the current session and removes them", async () => {
  const { user, session, repo, service } = await setup();

  for (const payload of [
    { endpoint: "http://example.com/push", keys: { p256dh: "k", auth: "a" } },
    { endpoint: "not-a-url", keys: { p256dh: "k", auth: "a" } },
    { endpoint: "https://push.example/endpoint", keys: { p256dh: "", auth: "a" } },
    { endpoint: "https://push.example/endpoint", keys: {} },
  ]) {
    await assert.rejects(
      service.subscribe(user.id, session.id, payload),
      (err) => err.statusCode === 422 && err.code === "validation_error",
    );
  }

  const sub = await service.subscribe(user.id, session.id, {
    endpoint: "https://push.example/endpoint-1",
    keys: { p256dh: "p256dh-key", auth: "auth-key" },
  }, "Test browser");
  assert.match(sub.id, /^[0-9a-f-]{36}$/);
  assert.equal(sub.userAgent, "Test browser");
  assert.equal("endpoint" in sub, false);
  assert.equal("p256dh" in sub, false);
  assert.equal("auth" in sub, false);
  assert.equal(repo.subscriptions.get(sub.id).sessionId, session.id);
  assert.equal(repo.subscriptions.get(sub.id).endpointHash.length, 64);

  const state = await service.getState(user.id);
  assert.equal(state.subscriptions.length, 1);

  assert.deepEqual(await service.unsubscribe(user.id, sub.id), { message: "Push subscription removed." });
  await assert.rejects(
    service.unsubscribe(user.id, sub.id),
    (err) => err.statusCode === 404 && err.code === "not_found",
  );
});

test("NotificationService returns 503 subscribe / disabled state when push is disabled", async () => {
  const { user, session, authRepo, repo } = await setup();
  const service = new NotificationService(repo, authRepo, null, { async sendNotification() {} }, {
    ...PUSH_ENV,
    PUSH_ENABLED: false,
  });
  const state = await service.getState(user.id);
  assert.equal(state.pushEnabled, false);
  assert.equal(state.publicKey, null);
  await assert.rejects(
    service.subscribe(user.id, session.id, {
      endpoint: "https://push.example/e",
      keys: { p256dh: "k", auth: "a" },
    }),
    (err) => err.statusCode === 503 && err.code === "push_disabled",
  );
  assert.deepEqual(await service.dispatchDue(new Date()), {
    sent: 0,
    failed: 0,
    removed: 0,
    skipped: 0,
    emailsSent: 0,
    emailsFailed: 0,
    emailsSkipped: 0,
  });
});

test("dispatchDue sends once per period, removes gone subscriptions and retries transient failures", async () => {
  const { user, session, repo, sender, sent, service, setPending } = await setup();
  const sub1 = repo.seedSubscription({ userId: user.id, sessionId: session.id, endpointHash: "1".repeat(64), endpoint: "https://push.example/1" });
  const sub2 = repo.seedSubscription({ userId: user.id, sessionId: session.id, endpointHash: "2".repeat(64), endpoint: "https://push.example/2" });
  repo.dueReminders = [dueDaily({ userId: user.id })];
  setPending(2);

  sender.mode = "ok";
  const originalSend = sender.sendNotification.bind(sender);
  let calls = 0;
  sender.sendNotification = async (subscription, payload) => {
    calls += 1;
    if (calls === 2) {
      const err = new Error("gone");
      err.statusCode = 410;
      throw err;
    }
    return originalSend(subscription, payload);
  };

  const first = await service.dispatchDue(new Date("2026-12-28T08:00:00.000Z"));
  sender.sendNotification = originalSend;
  assert.equal(first.sent, 1);
  assert.equal(first.removed, 1);
  assert.equal(first.failed, 0);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].payload.body, "You have 2 habits to check in today.");
  assert.equal(sent[0].payload.url, "/");
  assert.equal(sent[0].payload.tag, "daily_reminder");
  assert.equal(repo.subscriptions.has(sub2.id), false);
  assert.deepEqual(repo.purgedBefore.map((d) => d instanceof Date), [true]);

  // Same period is deduplicated for the remaining subscription.
  const repeat = await service.dispatchDue(new Date("2026-12-28T08:00:00.000Z"));
  assert.equal(repeat.sent, 0);
  assert.equal(sent.length, 1);

  // Transient failure releases the claim so a later dispatch can retry.
  repo.dueReminders = [dueDaily({ userId: user.id, kind: "weekly_review", periodKey: "2026-W53", locale: "fr" })];
  repo.deliveries.clear();
  sender.mode = "error";
  const failed = await service.dispatchDue(new Date("2026-12-28T08:01:00.000Z"));
  assert.equal(failed.failed, 1);
  assert.equal(failed.sent, 0);
  assert.equal(repo.deliveries.size, 0);

  sender.mode = "ok";
  const retried = await service.dispatchDue(new Date("2026-12-28T08:02:00.000Z"));
  assert.equal(retried.sent, 1);
  assert.equal(retried.failed, 0);
  assert.equal(sent.at(-1).payload.body, "Prenez quelques minutes pour revoir votre semaine et écrire dans votre journal.");
  assert.equal(sent.at(-1).payload.url, "/journal");
  assert.equal(sent.at(-1).payload.tag, "weekly_review");
});

test("dispatchDue skips daily reminder when nothing is pending today", async () => {
  const { user, session, repo, sent, service, setPending } = await setup();
  repo.seedSubscription({ userId: user.id, sessionId: session.id, endpointHash: "3".repeat(64) });
  repo.dueReminders = [dueDaily({ userId: user.id })];
  setPending(0);

  const stats = await service.dispatchDue(new Date("2026-12-28T08:00:00.000Z"));
  assert.deepEqual(stats, {
    sent: 0,
    failed: 0,
    removed: 0,
    skipped: 1,
    emailsSent: 0,
    emailsFailed: 0,
    emailsSkipped: 0,
  });
  assert.equal(sent.length, 0);
});

test("dispatchDue sends reminder emails even when push is disabled, dedupes and retries failures", async () => {
  const { user, repo, mailer, service, setPending } = await setup();
  const emailService = new NotificationService(
    repo,
    { withUser: (_id, fn) => fn() },
    service.todayService,
    null,
    { ...PUSH_ENV, PUSH_ENABLED: false },
    { mailer },
  );
  repo.dueEmailReminders = [dueEmail({ userId: user.id })];
  setPending(3);

  const first = await emailService.dispatchDue(new Date("2026-12-28T08:00:00.000Z"));
  assert.equal(first.emailsSent, 1);
  assert.equal(first.emailsFailed, 0);
  assert.equal(mailer.sent.length, 1);
  assert.equal(mailer.sent[0].type, "daily_reminder_email");
  assert.equal(mailer.sent[0].to, "alice@example.com");
  assert.equal(mailer.sent[0].pending, 3);
  assert.equal(mailer.sent[0].locale, "en");
  assert.equal(repo.purgedEmailBefore.length, 1);

  // Same period is deduplicated.
  const repeat = await emailService.dispatchDue(new Date("2026-12-28T08:00:30.000Z"));
  assert.equal(repeat.emailsSent, 0);
  assert.equal(mailer.sent.length, 1);

  // Weekly review is localized and sent independently.
  repo.dueEmailReminders = [
    dueEmail({ userId: user.id, kind: "weekly_review", periodKey: "2026-W53", locale: "fr" }),
  ];
  const weekly = await emailService.dispatchDue(new Date("2026-12-28T08:01:00.000Z"));
  assert.equal(weekly.emailsSent, 1);
  assert.equal(mailer.sent.at(-1).type, "weekly_review_email");
  assert.equal(mailer.sent.at(-1).locale, "fr");

  // Failed delivery releases the claim so the next scan can retry.
  repo.dueEmailReminders = [
    dueEmail({ userId: user.id, kind: "daily_reminder", periodKey: "2026-12-29" }),
  ];
  const originalSend = mailer.sendDailyReminderEmail;
  mailer.sendDailyReminderEmail = async () => { throw new Error("smtp down"); };
  const failed = await emailService.dispatchDue(new Date("2026-12-29T08:00:00.000Z"));
  assert.equal(failed.emailsFailed, 1);
  assert.equal(failed.emailsSent, 0);
  assert.equal(repo.emailDeliveries.size, 2); // prior daily + weekly remain
  mailer.sendDailyReminderEmail = originalSend;
  const retried = await emailService.dispatchDue(new Date("2026-12-29T08:01:00.000Z"));
  assert.equal(retried.emailsSent, 1);
  assert.equal(retried.emailsFailed, 0);
});

test("dispatchDue emails skip daily reminders when nothing is pending today", async () => {
  const { user, repo, mailer, service, setPending } = await setup();
  const emailService = new NotificationService(
    repo,
    { withUser: (_id, fn) => fn() },
    service.todayService,
    null,
    { ...PUSH_ENV, PUSH_ENABLED: false },
    { mailer },
  );
  repo.dueEmailReminders = [dueEmail({ userId: user.id })];
  setPending(0);

  const stats = await emailService.dispatchDue(new Date("2026-12-28T08:00:00.000Z"));
  assert.equal(stats.emailsSkipped, 1);
  assert.equal(stats.emailsSent, 0);
  assert.equal(mailer.sent.length, 0);
  assert.equal(repo.emailDeliveries.size, 0);
});

test("createApp wires the mailer into reminder email dispatch", async () => {
  const authRepo = new FakeAuthRepo();
  await authRepo.createUser({ email: "alice@example.com", name: "Alice", passwordHash: "hash" });
  const user = await authRepo.findUserByEmail("alice@example.com");
  const repo = new FakeNotificationRepo();
  const mailer = createFakeMailer();
  repo.dueEmailReminders = [dueEmail({ userId: user.id })];
  const app = createApp({
    db: stubDb,
    env: { ...testEnv, PUSH_ENABLED: false },
    corsOrigins: testEnv.CORS_ORIGINS,
    mailer,
    authRepository: authRepo,
    notificationRepository: repo,
  });
  const today = app.locals.notificationService.todayService;
  today.getToday = async () => ({ habits: [{ todayCheckIn: null }] });
  const stats = await app.locals.notificationService.dispatchDue(new Date("2026-12-28T08:00:00.000Z"));
  assert.equal(stats.emailsSent, 1);
  assert.equal(mailer.sent[0].type, "daily_reminder_email");
  assert.equal(mailer.sent[0].pending, 1);
});

test("notifications API: state, preferences, subscriptions, validation and push-disabled behavior", async (t) => {
  const authRepo = new FakeAuthRepo();
  const notificationRepo = new FakeNotificationRepo();
  const pushSender = { sent: [], async sendNotification(sub) { this.sent.push(sub); } };
  const app = createApp({
    db: stubDb,
    env: PUSH_ENV,
    corsOrigins: testEnv.CORS_ORIGINS,
    mailer: createFakeMailer(),
    authRepository: authRepo,
    notificationRepository: notificationRepo,
    pushSender,
  });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  t.after(() => new Promise((resolve) => server.close(resolve)));

  async function request(path, { method = "GET", body, cookie } = {}) {
    const headers = {};
    if (body !== undefined) headers["content-type"] = "application/json";
    if (cookie) headers.cookie = cookie;
    if (method !== "GET") headers.origin = ORIGIN;
    const res = await fetch(base + path, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    let data;
    try { data = JSON.parse(text); } catch { data = text; }
    return { res, data };
  }

  assert.equal((await request("/v1/notifications")).res.status, 401);
  assert.equal((await request("/v1/notifications/preferences", { method: "PATCH", body: { dailyReminderEnabled: true } })).res.status, 401);

  await request("/v1/auth/register", { method: "POST", body: { email: "alice@example.com", password: "Correct-Horse-9" } });
  const login = await request("/v1/auth/login", { method: "POST", body: { email: "alice@example.com", password: "Correct-Horse-9" } });
  const cookie = login.res.headers.getSetCookie().find((c) => c.startsWith("session_token=")).split(";")[0];

  const state = await request("/v1/notifications", { cookie });
  assert.equal(state.res.status, 200);
  assert.equal(state.data.pushEnabled, true);
  assert.equal(state.data.publicKey, "test-public-key");
  assert.equal(state.data.preferences.dailyReminderTime, "09:00");

  const patched = await request("/v1/notifications/preferences", {
    method: "PATCH",
    cookie,
    body: { dailyReminderEnabled: true, dailyReminderTime: "08:15", weeklyReviewDay: 5 },
  });
  assert.equal(patched.res.status, 200);
  assert.equal(patched.data.preferences.dailyReminderEnabled, true);
  assert.equal(patched.data.preferences.dailyReminderTime, "08:15");
  assert.equal(patched.data.preferences.weeklyReviewDay, 5);

  const invalid = await request("/v1/notifications/preferences", {
    method: "PATCH",
    cookie,
    body: { dailyReminderTime: "25:00" },
  });
  assert.equal(invalid.res.status, 422);
  assert.ok(Array.isArray(invalid.data.error.details.fieldErrors.dailyReminderTime));

  const subscribed = await request("/v1/notifications/subscriptions", {
    method: "POST",
    cookie,
    body: { endpoint: "https://push.example/endpoint-1", keys: { p256dh: "key", auth: "secret" } },
  });
  assert.equal(subscribed.res.status, 201);
  const subId = subscribed.data.subscription.id;
  assert.match(subId, /^[0-9a-f-]{36}$/);
  assert.equal("endpoint" in subscribed.data.subscription, false);

  assert.equal((await request("/v1/notifications/subscriptions/not-a-uuid", { method: "DELETE", cookie })).res.status, 422);
  const removed = await request(`/v1/notifications/subscriptions/${subId}`, { method: "DELETE", cookie });
  assert.equal(removed.res.status, 200);
  assert.equal(removed.data.message, "Push subscription removed.");
  assert.equal((await request(`/v1/notifications/subscriptions/${subId}`, { method: "DELETE", cookie })).res.status, 404);
});

test("notifications API reports push disabled and rejects new subscriptions with 503", async (t) => {
  const app = createApp({
    db: stubDb,
    env: { ...testEnv, PUSH_ENABLED: false },
    corsOrigins: testEnv.CORS_ORIGINS,
    mailer: createFakeMailer(),
    authRepository: new FakeAuthRepo(),
    notificationRepository: new FakeNotificationRepo(),
  });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  t.after(() => new Promise((resolve) => server.close(resolve)));

  async function request(path, { method = "GET", body, cookie } = {}) {
    const headers = {};
    if (body !== undefined) headers["content-type"] = "application/json";
    if (cookie) headers.cookie = cookie;
    if (method !== "GET") headers.origin = ORIGIN;
    const res = await fetch(base + path, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { res, data: await res.json().catch(() => null) };
  }

  await request("/v1/auth/register", { method: "POST", body: { email: "alice@example.com", password: "Correct-Horse-9" } });
  const login = await request("/v1/auth/login", { method: "POST", body: { email: "alice@example.com", password: "Correct-Horse-9" } });
  const cookie = login.res.headers.getSetCookie().find((c) => c.startsWith("session_token=")).split(";")[0];

  const state = await request("/v1/notifications", { cookie });
  assert.equal(state.data.pushEnabled, false);
  assert.equal(state.data.publicKey, null);

  const subscribe = await request("/v1/notifications/subscriptions", {
    method: "POST",
    cookie,
    body: { endpoint: "https://push.example/e", keys: { p256dh: "k", auth: "a" } },
  });
  assert.equal(subscribe.res.status, 503);
  assert.equal(subscribe.data.error.code, "push_disabled");
});

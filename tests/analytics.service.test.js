import test from "node:test";
import assert from "node:assert/strict";
import { createApp } from "../src/app.js";
import { AnalyticsService } from "../src/services/analytics.service.js";
import { FakeAuthRepo, createFakeMailer, testEnv, stubDb } from "./helpers/fake-auth-repo.js";
import { FakeAnalyticsRepo } from "./helpers/fake-feature-repos.js";

const ORIGIN = "http://localhost:5173";
const NOW = new Date("2026-12-28T12:00:00.000Z"); // Monday, 2026-12-28 in UTC

function day(value) {
  return new Date(`${value}T00:00:00.000Z`);
}

function sampleInsights() {
  return {
    goals: [
      {
        id: 1,
        year: 2026,
        title: "My 2026 habits",
        isDefault: true,
        archivedAt: null,
        createdAt: day("2026-01-01"),
        milestones: [],
        tasks: [],
        habits: [
          {
            id: 10,
            title: "Read",
            archivedAt: null,
            createdAt: day("2026-01-01"),
            schedules: [{
              effectiveFrom: day("2026-12-01"),
              timesPerWeek: 7,
              unit: "pages",
              targetAmount: 20,
              skipsPerMonth: 2,
              paused: false,
            }],
            checkIns: [
              { day: day("2026-12-25"), status: "skipped", amount: null },
              { day: day("2026-12-26"), status: "done", amount: 25 },
              { day: day("2026-12-27"), status: "done", amount: 20 },
            ],
          },
        ],
      },
      {
        id: 2,
        year: 2026,
        title: "Health",
        isDefault: false,
        archivedAt: null,
        createdAt: day("2026-01-02"),
        milestones: [
          { id: 20, completedAt: new Date("2026-02-01T10:00:00Z"), dueDate: day("2026-03-01") },
          { id: 21, completedAt: null, dueDate: day("2026-12-31") },
        ],
        tasks: [
          { id: 30, completedAt: new Date("2026-02-02T10:00:00Z"), dueDate: day("2026-02-01") },
          { id: 31, completedAt: null, dueDate: day("2026-12-20") },
          { id: 32, completedAt: null, dueDate: null },
        ],
        habits: [
          {
            id: 11,
            title: "Run",
            archivedAt: null,
            createdAt: day("2026-01-02"),
            schedules: [{
              effectiveFrom: day("2026-12-21"),
              timesPerWeek: 3,
              unit: "km",
              targetAmount: 5,
              skipsPerMonth: 2,
              paused: false,
            }],
            checkIns: [
              { day: day("2026-12-25"), status: "done", amount: 5 },
              { day: day("2026-12-26"), status: "done", amount: 5 },
              { day: day("2026-12-27"), status: "done", amount: 5 },
              { day: day("2026-12-28"), status: "done", amount: 5 },
            ],
          },
        ],
      },
    ],
    journalEntries: [
      { day: day("2026-12-27") },
      { day: day("2026-12-28") },
    ],
  };
}

async function setup() {
  const authRepo = new FakeAuthRepo();
  await authRepo.createUser({ email: "alice@example.com", name: "Alice", passwordHash: "hash" });
  const user = await authRepo.findUserByEmail("alice@example.com");
  await authRepo.updateUser(user.id, { timezone: "UTC" });
  const repo = new FakeAnalyticsRepo(sampleInsights());
  const service = new AnalyticsService(repo, authRepo, { now: () => NOW });
  return { authRepo, user, service };
}

test("AnalyticsService computes 30d summary, heatmap, streaks, goals and weekly review stats", async () => {
  const { user, service } = await setup();
  const insights = await service.getInsights(user.id, "30d");

  assert.equal(insights.asOf, "2026-12-28");
  assert.equal(insights.timezone, "UTC");
  assert.deepEqual(insights.range, {
    key: "30d",
    from: "2026-11-29",
    to: "2026-12-28",
    bucket: "day",
  });

  assert.equal(insights.summary.activeHabits, 2);
  assert.equal(insights.summary.trackedHabits, 2);
  assert.equal(insights.summary.journalEntries, 2);
  assert.equal(insights.summary.expected, 36);
  assert.equal(insights.summary.done, 6);
  assert.equal(insights.summary.skipped, 1);
  assert.equal(insights.summary.missed, 28);
  assert.equal(insights.summary.pending, 1);
  assert.equal(insights.summary.completionRate, 17.1);

  assert.equal(insights.trend.length, 30);
  assert.equal(insights.trend[0].start, "2026-11-29");
  assert.equal(insights.trend[0].expected, 0);
  assert.equal(insights.trend[0].completionRate, 0);
  const last = insights.trend.at(-1);
  assert.equal(last.start, "2026-12-28");
  assert.equal(last.expected, 2);
  assert.equal(last.done, 1);
  assert.equal(last.pending, 1);
  assert.equal(last.completionRate, 100);

  assert.equal(insights.heatmap.length, 30);
  assert.equal(insights.heatmap[0].day, "2026-11-29");
  assert.equal(insights.heatmap[0].expected, 0);
  assert.equal(insights.heatmap.at(-1).day, "2026-12-28");
  assert.equal(insights.heatmap.at(-1).expected, 2);

  const read = insights.habits.find((h) => h.title === "Read");
  assert.equal(read.unit, "pages");
  assert.equal(read.targetAmount, 20);
  assert.equal(read.timesPerWeek, 7);
  assert.equal(read.streak.current, 3);
  assert.equal(read.streak.unit, "days");
  assert.equal(read.totals.expected, 28);
  assert.equal(read.totals.done, 2);
  assert.equal(read.totals.skipped, 1);
  assert.equal(read.totals.missed, 24);
  assert.equal(read.totals.pending, 1);
  assert.equal(read.totals.completionRate, 7.4);

  const run = insights.habits.find((h) => h.title === "Run");
  assert.equal(run.streak.current, 1);
  assert.equal(run.streak.unit, "weeks");
  assert.equal(run.streak.mode, "weekly");
  assert.equal(run.totals.expected, 8);
  assert.equal(run.totals.done, 4);
  assert.equal(run.totals.missed, 4);
  assert.equal(run.totals.completionRate, 50);

  assert.equal(insights.streaks.length, 2);
  assert.equal(insights.streaks[0].title, "Read");
  assert.equal(insights.streaks[0].current, 3);
  assert.equal(insights.streaks[1].title, "Run");
  assert.equal(insights.streaks[1].current, 1);

  assert.equal(insights.goals.length, 1);
  const health = insights.goals[0];
  assert.equal(health.title, "Health");
  assert.deepEqual(health.milestones, { total: 2, completed: 1 });
  assert.deepEqual(health.tasks, { total: 3, completed: 1, overdue: 1 });
  assert.deepEqual(health.habits, { total: 1, active: 1 });
  assert.equal(health.planned, 8);
  assert.equal(health.actual, 4);
  assert.equal(health.missed, 4);
  assert.equal(health.completionRate, 50);

  assert.equal(insights.week.start, "2026-12-28");
  assert.equal(insights.week.end, "2027-01-03");
  assert.equal(insights.week.expected, 2);
  assert.equal(insights.week.done, 1);
  assert.equal(insights.week.pending, 1);
  assert.equal(insights.week.journalEntries, 1);
  assert.equal(insights.week.completionRate, 100);
});

test("AnalyticsService buckets 90d by week and 12m by month, and rejects invalid ranges", async () => {
  const { user, service } = await setup();

  const weekly = await service.getInsights(user.id, "90d");
  assert.equal(weekly.range.bucket, "week");
  assert.equal(weekly.range.from, "2026-09-30");
  assert.equal(weekly.heatmap.length, 90);
  assert.ok(weekly.trend.length >= 13 && weekly.trend.length <= 14);
  assert.equal(weekly.trend[0].start, "2026-09-30");
  assert.equal(weekly.trend.at(-1).end, "2026-12-28");
  assert.equal(weekly.trend.reduce((sum, bucket) => sum + bucket.expected, 0), weekly.summary.expected);
  assert.equal(weekly.trend.reduce((sum, bucket) => sum + bucket.done, 0), weekly.summary.done);

  const monthly = await service.getInsights(user.id, "12m");
  assert.equal(monthly.range.bucket, "month");
  assert.equal(monthly.range.from, "2026-01-01");
  assert.equal(monthly.trend.length, 12);
  assert.equal(monthly.trend[0].start, "2026-01-01");
  assert.equal(monthly.trend[0].end, "2026-01-31");
  assert.equal(monthly.trend.at(-1).start, "2026-12-01");
  assert.equal(monthly.trend.at(-1).end, "2026-12-28");
  assert.equal(monthly.trend.at(-1).expected, 36);
  assert.equal(monthly.heatmap.length, 362);

  await assert.rejects(
    service.getInsights(user.id, "7d"),
    (err) => err.statusCode === 422 && err.code === "validation_error",
  );
});

test("insights API requires auth, validates range and returns the analytics snapshot", async (t) => {
  const authRepo = new FakeAuthRepo();
  await authRepo.createUser({ email: "alice@example.com", name: "Alice", passwordHash: "hash" });
  const user = await authRepo.findUserByEmail("alice@example.com");
  await authRepo.updateUser(user.id, { timezone: "UTC" });
  const analyticsRepo = new FakeAnalyticsRepo(sampleInsights());
  const app = createApp({
    db: stubDb,
    env: { ...testEnv, PUSH_ENABLED: false },
    corsOrigins: testEnv.CORS_ORIGINS,
    mailer: createFakeMailer(),
    authRepository: authRepo,
    analyticsRepository: analyticsRepo,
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

  assert.equal((await request("/v1/insights")).res.status, 401);

  // The fixture user was created directly (not via the API) so seed a session.
  const { rawToken } = await (async () => {
    const { generateToken } = await import("../src/lib/crypto.js");
    const rawToken = generateToken();
    const { hashToken } = await import("../src/lib/crypto.js");
    await authRepo.createSession({
      userId: user.id,
      tokenHash: hashToken(rawToken),
      expiresAt: new Date(Date.now() + 86400000),
    });
    return { rawToken };
  })();
  const cookie = `session_token=${rawToken}`;

  const ok = await request("/v1/insights?range=90d", { cookie });
  assert.equal(ok.res.status, 200);
  assert.equal(ok.data.range.key, "90d");
  assert.equal(ok.data.range.bucket, "week");
  assert.equal(ok.data.summary.done, 6);
  assert.equal("passwordHash" in ok.data, false);

  const invalid = await request("/v1/insights?range=7d", { cookie });
  assert.equal(invalid.res.status, 422);
  assert.ok(invalid.data.error.details.fieldErrors.range);
});

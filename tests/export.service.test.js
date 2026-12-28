import test from "node:test";
import assert from "node:assert/strict";
import { unzipSync, strFromU8 } from "fflate";
import { createApp } from "../src/app.js";
import { ExportService, toCsv } from "../src/services/export.service.js";
import { FakeAuthRepo, createFakeMailer, testEnv, stubDb } from "./helpers/fake-auth-repo.js";
import { FakeExportRepo } from "./helpers/fake-feature-repos.js";

const PASSWORD = "Correct-Horse-9";
const ORIGIN = "http://localhost:5173";

function sampleContent() {
  return {
    goals: [
      {
        id: 1,
        year: 2026,
        title: 'Read "more", daily',
        description: "Line one\nLine two",
        isDefault: false,
        archivedAt: null,
        createdAt: new Date("2026-01-01T10:00:00.000Z"),
        updatedAt: new Date("2026-01-02T10:00:00.000Z"),
        milestones: [
          {
            id: 10,
            goalId: 1,
            title: "Read 12 books",
            description: "One per month",
            dueDate: new Date("2026-12-31T00:00:00.000Z"),
            position: 0,
            completedAt: null,
            createdAt: new Date("2026-01-01T10:00:00.000Z"),
            updatedAt: new Date("2026-01-01T10:00:00.000Z"),
          },
        ],
        tasks: [
          {
            id: 20,
            goalId: 1,
            milestoneId: 10,
            title: "Pick first book",
            dueDate: null,
            completedAt: new Date("2026-01-03T10:00:00.000Z"),
            createdAt: new Date("2026-01-01T10:00:00.000Z"),
            updatedAt: new Date("2026-01-03T10:00:00.000Z"),
          },
        ],
        habits: [
          {
            id: 30,
            goalId: 1,
            milestoneId: 10,
            title: "Read before bed",
            archivedAt: null,
            createdAt: new Date("2026-01-01T10:00:00.000Z"),
            updatedAt: new Date("2026-01-01T10:00:00.000Z"),
            schedules: [
              {
                habitId: 30,
                effectiveFrom: new Date("2026-01-01T00:00:00.000Z"),
                timesPerWeek: 5,
                unit: "pages",
                targetAmount: 20,
                skipsPerMonth: 2,
                paused: false,
                createdAt: new Date("2026-01-01T10:00:00.000Z"),
              },
            ],
            months: [
              {
                id: 40,
                habitId: 30,
                month: new Date("2026-01-01T00:00:00.000Z"),
                description: "Start small",
                completedAt: null,
                createdAt: new Date("2026-01-01T10:00:00.000Z"),
                updatedAt: new Date("2026-01-01T10:00:00.000Z"),
              },
            ],
            checkIns: [
              {
                habitId: 30,
                day: new Date("2026-01-05T00:00:00.000Z"),
                status: "done",
                amount: 25,
                createdAt: new Date("2026-01-05T20:00:00.000Z"),
                updatedAt: new Date("2026-01-05T20:00:00.000Z"),
              },
              {
                habitId: 30,
                day: new Date("2026-01-06T00:00:00.000Z"),
                status: "skipped",
                amount: null,
                createdAt: new Date("2026-01-06T20:00:00.000Z"),
                updatedAt: new Date("2026-01-06T20:00:00.000Z"),
              },
            ],
          },
        ],
      },
    ],
    journalEntries: [
      {
        day: new Date("2026-01-05T00:00:00.000Z"),
        body: "Good day, with a comma\nand a newline",
        createdAt: new Date("2026-01-05T21:00:00.000Z"),
        updatedAt: new Date("2026-01-05T21:00:00.000Z"),
      },
    ],
    notificationPreferences: {
      dailyReminderEnabled: true,
      dailyReminderMinutes: 450,
      weeklyReviewEnabled: false,
      weeklyReviewDay: 7,
      weeklyReviewMinutes: 600,
      updatedAt: new Date("2026-01-01T10:00:00.000Z"),
    },
  };
}

test("toCsv escapes commas, quotes and newlines and leaves empty values blank", () => {
  const csv = toCsv(["a", "b", "c", "d"], [
    { a: 'x,"y"', b: "line\nbreak", c: null, d: false },
  ]);
  assert.equal(csv, 'a,b,c,d\r\n"x,""y""","line\nbreak",,false\r\n');
});

test("ExportService produces a complete sanitized JSON snapshot", async () => {
  const authRepo = new FakeAuthRepo();
  await authRepo.createUser({ email: "alice@example.com", name: "Alice", passwordHash: "secret-hash" });
  const user = await authRepo.findUserByEmail("alice@example.com");
  const service = new ExportService(new FakeExportRepo(sampleContent()), authRepo, {
    now: () => new Date("2026-12-28T15:00:00.000Z"),
  });

  const exported = await service.exportData(user.id, "json");
  assert.equal(exported.filename, "habit-diary-export-2026-12-28.json");
  assert.equal(exported.contentType, "application/json; charset=utf-8");
  assert.equal(typeof exported.body, "string");

  const data = JSON.parse(exported.body);
  assert.equal(data.formatVersion, 1);
  assert.equal(data.user.email, "alice@example.com");
  assert.equal(data.user.name, "Alice");
  assert.equal("passwordHash" in data.user, false);
  assert.equal(JSON.stringify(data).includes("secret-hash"), false);
  assert.equal(data.goals.length, 1);
  assert.equal(data.goals[0].title, 'Read "more", daily');
  assert.equal(data.goals[0].milestones[0].dueDate, "2026-12-31");
  assert.equal(data.goals[0].tasks[0].completedAt, "2026-01-03T10:00:00.000Z");
  assert.equal(data.goals[0].habits[0].schedules[0].targetAmount, 20);
  assert.equal(data.goals[0].habits[0].months[0].month, "2026-01-01");
  assert.deepEqual(data.goals[0].habits[0].checkIns.map((c) => [c.day, c.status, c.amount]), [
    ["2026-01-05", "done", 25],
    ["2026-01-06", "skipped", null],
  ]);
  assert.equal(data.journalEntries[0].body, "Good day, with a comma\nand a newline");
  assert.equal(data.notificationPreferences.dailyReminderTime, "07:30");
  assert.equal(data.notificationPreferences.weeklyReviewTime, "10:00");
  assert.equal("pushSubscriptions" in data, false);
  assert.equal("sessions" in data, false);
});

test("ExportService produces a ZIP with one CSV per dataset", async () => {
  const authRepo = new FakeAuthRepo();
  await authRepo.createUser({ email: "alice@example.com", name: "Alice", passwordHash: "secret-hash" });
  const user = await authRepo.findUserByEmail("alice@example.com");
  const service = new ExportService(new FakeExportRepo(sampleContent()), authRepo, {
    now: () => new Date("2026-12-28T15:00:00.000Z"),
  });

  const exported = await service.exportData(user.id, "csv");
  assert.equal(exported.filename, "habit-diary-export-2026-12-28.zip");
  assert.equal(exported.contentType, "application/zip");
  assert.ok(Buffer.isBuffer(exported.body));

  const files = unzipSync(new Uint8Array(exported.body));
  assert.deepEqual(Object.keys(files).sort(), [
    "check_ins.csv",
    "goals.csv",
    "habit_months.csv",
    "habit_schedules.csv",
    "habits.csv",
    "journal_entries.csv",
    "milestones.csv",
    "notification_preferences.csv",
    "profile.csv",
    "tasks.csv",
  ]);
  const read = (name) => strFromU8(files[name]);
  assert.match(read("profile.csv"), /^id,email,name,timezone,locale,created_at,updated_at\r\n/);
  assert.equal(read("profile.csv").includes("secret-hash"), false);
  assert.match(read("goals.csv"), /"Read ""more"", daily"/);
  assert.match(read("journal_entries.csv"), /"Good day, with a comma\nand a newline"/);
  assert.match(read("check_ins.csv"), /linebreak|^habit_id,day,status,amount,created_at,updated_at/);
  assert.match(read("check_ins.csv"), /2026-01-05,done,25,/);
  assert.match(read("habit_schedules.csv"), /30,2026-01-01,5,pages,20,2,false,/);
  assert.match(read("notification_preferences.csv"), /true,07:30,false,7,10:00,/);
});

test("ExportService rejects unsupported formats with 422", async () => {
  const authRepo = new FakeAuthRepo();
  await authRepo.createUser({ email: "alice@example.com", name: "Alice", passwordHash: "hash" });
  const user = await authRepo.findUserByEmail("alice@example.com");
  const service = new ExportService(new FakeExportRepo(), authRepo);
  await assert.rejects(
    service.exportData(user.id, "xml"),
    (err) => err.statusCode === 422 && err.code === "validation_error",
  );
});

test("export API downloads JSON and CSV ZIP attachments with validation and auth", async (t) => {
  const authRepo = new FakeAuthRepo();
  const exportRepo = new FakeExportRepo(sampleContent());
  const app = createApp({
    db: stubDb,
    env: { ...testEnv, PUSH_ENABLED: false },
    corsOrigins: testEnv.CORS_ORIGINS,
    mailer: createFakeMailer(),
    authRepository: authRepo,
    exportRepository: exportRepo,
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
    const buffer = Buffer.from(await res.arrayBuffer());
    let data = buffer.toString("utf8");
    try { data = JSON.parse(data); } catch { /* binary or text */ }
    return { res, data, buffer };
  }

  assert.equal((await request("/v1/me/export?format=json")).res.status, 401);

  await request("/v1/auth/register", { method: "POST", body: { email: "alice@example.com", password: PASSWORD } });
  const login = await request("/v1/auth/login", { method: "POST", body: { email: "alice@example.com", password: PASSWORD } });
  const cookie = login.res.headers.getSetCookie().find((c) => c.startsWith("session_token=")).split(";")[0];

  const json = await request("/v1/me/export?format=json", { cookie });
  assert.equal(json.res.status, 200);
  assert.match(json.res.headers.get("content-type"), /application\/json/);
  assert.match(json.res.headers.get("content-disposition"), /attachment; filename="habit-diary-export-\d{4}-\d{2}-\d{2}\.json"/);
  assert.equal(json.res.headers.get("cache-control"), "no-store");
  assert.equal(json.data.user.email, "alice@example.com");
  assert.equal("passwordHash" in json.data.user, false);

  const csv = await request("/v1/me/export?format=csv", { cookie });
  assert.equal(csv.res.status, 200);
  assert.equal(csv.res.headers.get("content-type"), "application/zip");
  assert.match(csv.res.headers.get("content-disposition"), /\.zip"/);
  assert.ok(Object.keys(unzipSync(new Uint8Array(csv.buffer))).includes("goals.csv"));

  const defaultJson = await request("/v1/me/export", { cookie });
  assert.equal(defaultJson.res.status, 200);
  assert.equal(defaultJson.data.formatVersion, 1);

  const invalid = await request("/v1/me/export?format=xml", { cookie });
  assert.equal(invalid.res.status, 422);
  assert.ok(invalid.data.error.details.fieldErrors.format);
});

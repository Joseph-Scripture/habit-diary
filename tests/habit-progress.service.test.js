import test from "node:test";
import assert from "node:assert/strict";
import { HabitService } from "../src/services/habit.service.js";
import { FakeAuthRepo } from "./helpers/fake-auth-repo.js";
import { FakeHabitRepo } from "./helpers/fake-habit-repo.js";

const NOW = new Date("2026-12-21T12:00:00.000Z");
const MONTHS = [{ description: "Build the routine" }];
const isNotFound = (err) => err.statusCode === 404 && err.code === "not_found";
const isFieldError = (field) => (err) =>
  err.statusCode === 422 &&
  err.code === "validation_error" &&
  Boolean(err.details?.fieldErrors?.[field]);

async function setup() {
  const authRepo = new FakeAuthRepo();
  await authRepo.createUser({ email: "alice@example.com", name: "Alice", passwordHash: "hash" });
  const alice = await authRepo.findUserByEmail("alice@example.com");
  const bob = await authRepo.createUser({ email: "bob@example.com", name: "Bob", passwordHash: "hash" });
  const habitRepo = new FakeHabitRepo();
  const service = new HabitService(habitRepo, authRepo, { now: () => NOW });
  return { service, habitRepo, alice, bob };
}

test("getProgress derives daily streak, month counts and lifetime totals from schedule versions and check-ins", async () => {
  const { service, alice } = await setup();
  const today = "2026-12-21";

  const habit = await service.createHabit(alice.id, {
    title: "Run",
    schedule: { effectiveFrom: "2026-12-17", timesPerWeek: 7, skipsPerMonth: 2 },
    months: MONTHS,
  });
  await service.upsertCheckIn(alice.id, habit.id, { day: "2026-12-17", status: "done" });
  await service.upsertCheckIn(alice.id, habit.id, { day: "2026-12-18", status: "skipped" });
  await service.upsertCheckIn(alice.id, habit.id, { day: "2026-12-19", status: "done" });
  // 2026-12-20 left unrecorded (missed)
  await service.upsertCheckIn(alice.id, habit.id, { day: today, status: "done" });

  const progress = await service.getProgress(alice.id, habit.id);
  assert.deepEqual(progress, {
    asOf: today,
    streak: {
      current: 1,
      mode: "daily",
      timesPerWeek: 7,
      unit: "days",
    },
    month: {
      month: "2026-12",
      expected: 5,
      done: 3,
      skipped: 1,
      missed: 1,
      pending: 0,
      covered: 4,
    },
    total: {
      since: "2026-12-17",
      expected: 5,
      done: 3,
      skipped: 1,
      missed: 1,
      pending: 0,
      covered: 4,
    },
  });

  // A previous month has no expectations; lifetime totals are unaffected.
  const november = await service.getProgress(alice.id, habit.id, { month: "2026-11" });
  assert.equal(november.month.month, "2026-11");
  assert.equal(november.month.expected, 0);
  assert.equal(november.total.expected, 5);

  // Pausing today makes today non-expected but keeps an existing optional check-in.
  await service.addScheduleVersion(alice.id, habit.id, { paused: true });
  const paused = await service.getProgress(alice.id, habit.id);
  assert.equal(paused.month.expected, 4);
  assert.equal(paused.month.pending, 0);
  assert.equal(paused.streak.current, 0); // today neutral; 20th missed resets
});

test("getCalendar returns every day with schedule-version state and serialized check-ins", async () => {
  const { service, alice } = await setup();
  const habit = await service.createHabit(alice.id, {
    title: "Run",
    schedule: { effectiveFrom: "2026-12-17", timesPerWeek: 7, skipsPerMonth: 2 },
    months: MONTHS,
  });
  await service.upsertCheckIn(alice.id, habit.id, { day: "2026-12-17", status: "done" });
  await service.upsertCheckIn(alice.id, habit.id, { day: "2026-12-18", status: "skipped" });
  await service.upsertCheckIn(alice.id, habit.id, { day: "2026-12-21", status: "done" });

  const calendar = await service.getCalendar(alice.id, habit.id, { month: "2026-12" });
  assert.equal(calendar.asOf, "2026-12-21");
  assert.equal(calendar.month, "2026-12");
  assert.equal(calendar.days.length, 31);
  const byDay = Object.fromEntries(calendar.days.map((day) => [day.day, day]));
  assert.equal(byDay["2026-12-16"].state, "before_start");
  assert.equal(byDay["2026-12-17"].state, "done");
  assert.equal(byDay["2026-12-17"].checkIn.status, "done");
  assert.equal(byDay["2026-12-17"].checkIn.day, "2026-12-17");
  assert.equal(byDay["2026-12-18"].state, "skipped");
  assert.equal(byDay["2026-12-19"].state, "missed");
  assert.equal(byDay["2026-12-20"].state, "missed");
  assert.equal(byDay["2026-12-21"].state, "done");
  assert.equal(byDay["2026-12-22"].state, "future");
  assert.equal(byDay["2026-12-22"].expected, false);

  // Future schedule pause is reflected, but future days remain future.
  await service.addScheduleVersion(alice.id, habit.id, {
    effectiveFrom: "2026-12-25",
    paused: true,
  });
  const pausedCalendar = await service.getCalendar(alice.id, habit.id);
  const pausedDay = pausedCalendar.days.find((day) => day.day === "2026-12-25");
  assert.equal(pausedDay.state, "future");
  assert.equal(pausedDay.paused, true);
  assert.equal(pausedDay.expected, false);
});

test("progress and calendar validate month, scope by owner and return mode-specific streak units", async () => {
  const { service, alice, bob } = await setup();
  const habit = await service.createHabit(alice.id, {
    title: "Run three times",
    schedule: { effectiveFrom: "2026-12-14", timesPerWeek: 3, skipsPerMonth: 2 },
    months: MONTHS,
  });

  await assert.rejects(service.getProgress(alice.id, habit.id, { month: "2026-13" }), isFieldError("month"));
  await assert.rejects(service.getCalendar(alice.id, habit.id, { month: "bad" }), isFieldError("month"));
  await assert.rejects(service.getProgress(alice.id, 99999), isNotFound);
  await assert.rejects(service.getCalendar(alice.id, 99999), isNotFound);
  await assert.rejects(service.getProgress(bob.id, habit.id), isNotFound);
  await assert.rejects(service.getCalendar(bob.id, habit.id), isNotFound);

  await service.upsertCheckIn(alice.id, habit.id, { day: "2026-12-14", status: "done" });
  await service.upsertCheckIn(alice.id, habit.id, { day: "2026-12-15", status: "done" });
  await service.upsertCheckIn(alice.id, habit.id, { day: "2026-12-16", status: "done" });
  const weekly = await service.getProgress(alice.id, habit.id);
  assert.deepEqual(weekly.streak, {
    current: 1,
    mode: "weekly",
    timesPerWeek: 3,
    unit: "weeks",
  });
});

import test from "node:test";
import assert from "node:assert/strict";
import { HabitService } from "../src/services/habit.service.js";
import { TodayService } from "../src/services/today.service.js";
import { mapPrismaError } from "../src/lib/prisma-errors.js";
import { FakeAuthRepo } from "./helpers/fake-auth-repo.js";
import { FakeHabitRepo } from "./helpers/fake-habit-repo.js";
import { FakeJournalRepo } from "./helpers/fake-journal-repo.js";
import { appDay } from "../src/lib/diary-day.js";
import { addDays, lastDayOfMonth, monthStartOf } from "../src/lib/date-only.js";

async function setup({ instant = new Date("2026-12-21T12:00:00.000Z"), timezone = "Africa/Douala" } = {}) {
  const authRepo = new FakeAuthRepo();
  await authRepo.createUser({ email: "alice@example.com", name: "Alice", passwordHash: "hash" });
  const alice = await authRepo.findUserByEmail("alice@example.com");
  if (timezone !== alice.timezone) await authRepo.updateUser(alice.id, { timezone });
  const bob = await authRepo.createUser({ email: "bob@example.com", name: "Bob", passwordHash: "hash" });

  const habitRepo = new FakeHabitRepo();
  let now = instant;
  const service = new HabitService(habitRepo, authRepo, { now: () => now });
  const journalRepo = new FakeJournalRepo();
  const todayService = new TodayService(habitRepo, habitRepo, journalRepo, authRepo, { now: () => now });
  return {
    authRepo,
    habitRepo,
    journalRepo,
    service,
    todayService,
    alice,
    bob,
    get now() { return now; },
    setNow(value) { now = value; },
  };
}

const MONTHS = [{ description: "Build the routine" }];

async function measurableHabit(service, userId, extra = {}) {
  return service.createHabit(userId, {
    title: "Morning run",
    schedule: { unit: "km", targetAmount: 5, skipsPerMonth: 2, ...(extra.schedule || {}) },
    months: MONTHS,
    ...extra,
  });
}

const isCode = (statusCode, code) => (err) =>
  err.statusCode === statusCode && err.code === code;

test("schedule versions: append future versions, reject past/duplicate/unit changes and correct today only", async () => {
  const { service, habitRepo, alice, bob } = await setup();
  const today = appDay(new Date("2026-12-21T12:00:00.000Z"), "Africa/Douala");
  const habit = await measurableHabit(service, alice.id, {
    schedule: { timesPerWeek: 3, unit: "km", targetAmount: 5, skipsPerMonth: 1 },
  });
  assert.equal(habit.currentSchedule.effectiveFrom, today);

  const future = addDays(today, 5);
  const second = await service.addScheduleVersion(alice.id, habit.id, {
    effectiveFrom: future,
    timesPerWeek: 5,
    targetAmount: 8.5,
    skipsPerMonth: 2,
  });
  assert.equal(second.effectiveFrom, future);
  assert.equal(second.timesPerWeek, 5);
  assert.equal(second.unit, "km");
  assert.equal(second.targetAmount, 8.5);
  assert.equal(second.skipsPerMonth, 2);
  assert.equal(second.paused, false);

  const all = await service.listSchedules(alice.id, habit.id);
  assert.deepEqual(all.map((s) => s.effectiveFrom), [future, today]);

  const before = await service.getEffectiveSchedule(alice.id, habit.id, addDays(today, 4));
  assert.equal(before.day, addDays(today, 4));
  assert.equal(before.schedule.effectiveFrom, today);
  assert.equal(before.schedule.timesPerWeek, 3);
  const onFuture = await service.getEffectiveSchedule(alice.id, habit.id, future);
  assert.equal(onFuture.schedule.timesPerWeek, 5);
  const defaultDay = await service.getEffectiveSchedule(alice.id, habit.id);
  assert.equal(defaultDay.day, today);
  assert.equal(defaultDay.schedule.effectiveFrom, today);
  const earlier = await service.getEffectiveSchedule(alice.id, habit.id, addDays(today, -1));
  assert.equal(earlier.schedule, null);

  // Duplicate effective date, past effective date, and unit changes are rejected.
  await assert.rejects(
    service.addScheduleVersion(alice.id, habit.id, { effectiveFrom: future }),
    isCode(409, "schedule_exists"),
  );
  await assert.rejects(
    service.addScheduleVersion(alice.id, habit.id, { effectiveFrom: addDays(today, -1) }),
    isCode(422, "schedule_effective_in_past"),
  );
  await assert.rejects(
    service.addScheduleVersion(alice.id, habit.id, {
      effectiveFrom: addDays(today, 10),
      unit: "minutes",
      targetAmount: 30,
    }),
    isCode(422, "unit_immutable"),
  );
  await assert.rejects(
    service.addScheduleVersion(alice.id, habit.id, {
      effectiveFrom: addDays(today, 10),
      unit: null,
      targetAmount: null,
    }),
    isCode(422, "unit_immutable"),
  );
  await assert.rejects(
    service.addScheduleVersion(alice.id, habit.id, { effectiveFrom: "2026-02-30" }),
    (err) => err.statusCode === 422 && err.code === "validation_error" && Boolean(err.details.fieldErrors.effectiveFrom),
  );

  // Today's version can be corrected in place; the unit remains immutable.
  const corrected = await service.updateTodaySchedule(alice.id, habit.id, today, {
    timesPerWeek: 4,
    targetAmount: 6.25,
    paused: true,
  });
  assert.equal(corrected.effectiveFrom, today);
  assert.equal(corrected.timesPerWeek, 4);
  assert.equal(corrected.targetAmount, 6.25);
  assert.equal(corrected.paused, true);
  assert.equal(corrected.unit, "km");
  await assert.rejects(
    service.updateTodaySchedule(alice.id, habit.id, future, { timesPerWeek: 2 }),
    isCode(422, "schedule_not_editable"),
  );
  await assert.rejects(
    service.updateTodaySchedule(alice.id, habit.id, addDays(today, -1), { timesPerWeek: 2 }),
    isCode(422, "schedule_effective_in_past"),
  );
  await assert.rejects(
    service.updateTodaySchedule(alice.id, habit.id, today, { unit: "m", targetAmount: 5000 }),
    isCode(422, "unit_immutable"),
  );
  await assert.rejects(
    service.updateTodaySchedule(alice.id, habit.id, today, {}),
    (err) => err.statusCode === 422 && Boolean(err.details.fieldErrors.request),
  );

  // Archived habits and habits under archived goals reject new schedule versions.
  await assert.rejects(
    service.addScheduleVersion(bob.id, habit.id, {}),
    isCode(404, "not_found"),
  );
  await service.updateHabit(alice.id, habit.id, { archived: true });
  await assert.rejects(
    service.addScheduleVersion(alice.id, habit.id, { effectiveFrom: addDays(today, 1) }),
    isCode(409, "habit_archived"),
  );
  const archivedGoal = habitRepo.seedGoal(alice.id, { title: "Old", archivedAt: new Date() });
  const underArchivedGoal = await habitRepo.createHabit({
    userId: alice.id,
    year: 2026,
    goalId: archivedGoal.id,
    title: "Under archived goal",
    schedule: {
      effectiveFrom: new Date(`${today}T00:00:00.000Z`),
      timesPerWeek: 7,
      unit: null,
      targetAmount: null,
      skipsPerMonth: 2,
      paused: false,
    },
    months: [{ month: new Date(`${monthStartOf(today)}T00:00:00.000Z`), description: "x" }],
  });
  await assert.rejects(
    service.addScheduleVersion(alice.id, underArchivedGoal.id, {}),
    isCode(409, "goal_archived"),
  );
  // Foreign users cannot add versions either.
  await assert.rejects(service.listSchedules(bob.id, habit.id), isCode(404, "not_found"));
  await assert.rejects(service.getEffectiveSchedule(bob.id, habit.id), isCode(404, "not_found"));
  await assert.rejects(service.updateTodaySchedule(bob.id, habit.id, today, { paused: false }), isCode(404, "not_found"));
});

test("check-ins: upsert is idempotent, backfill works and validation returns stable codes", async () => {
  const { service, habitRepo, alice, bob } = await setup();
  const today = appDay(new Date("2026-12-21T12:00:00.000Z"), "Africa/Douala");
  const habit = await service.createHabit(alice.id, {
    title: "Morning run",
    schedule: {
      effectiveFrom: "2026-12-01",
      unit: "km",
      targetAmount: 5,
      skipsPerMonth: 2,
    },
    months: MONTHS,
  });

  // Default day is the current diary day.
  const first = await service.upsertCheckIn(alice.id, habit.id, { status: "done", amount: 5 });
  assert.equal(first.day, today);
  assert.equal(first.status, "done");
  assert.equal(first.amount, 5);
  const createdAt = first.createdAt;

  // Repeated upsert updates the single row and preserves created_at.
  const updated = await service.upsertCheckIn(alice.id, habit.id, { status: "done", amount: "7.50" });
  assert.equal(updated.day, today);
  assert.equal(updated.amount, 7.5);
  assert.equal(updated.createdAt, createdAt);
  const todayRows = await habitRepo.listCheckInsForHabit(habit.id, {
    from: new Date(`${today}T00:00:00.000Z`),
    to: new Date(`${today}T00:00:00.000Z`),
  });
  assert.equal(todayRows.length, 1);

  // Status can change and amount rules follow the resulting state.
  const skipped = await service.upsertCheckIn(alice.id, habit.id, { status: "skipped" });
  assert.equal(skipped.status, "skipped");
  assert.equal(skipped.amount, null);
  const doneAgain = await service.upsertCheckIn(alice.id, habit.id, { status: "done", amount: 2.25 });
  assert.equal(doneAgain.amount, 2.25);

  // Explicit earlier day backfills; before start and future days are rejected.
  const backfillDay = "2026-12-10";
  const backfill = await service.upsertCheckIn(alice.id, habit.id, {
    day: backfillDay,
    status: "done",
    amount: 3,
  });
  assert.equal(backfill.day, backfillDay);
  assert.equal(backfill.amount, 3);
  await assert.rejects(
    service.upsertCheckIn(alice.id, habit.id, { day: "2026-11-30", status: "done", amount: 1 }),
    isCode(422, "checkin_before_start"),
  );
  await assert.rejects(
    service.upsertCheckIn(alice.id, habit.id, { day: addDays(today, 1), status: "done", amount: 1 }),
    isCode(422, "checkin_in_future"),
  );

  // Validation failures with distinct stable codes.
  await assert.rejects(
    service.upsertCheckIn(alice.id, habit.id, { day: "2026-12-12", status: "done" }),
    isCode(422, "amount_required"),
  );
  await assert.rejects(
    service.upsertCheckIn(alice.id, habit.id, { day: "2026-12-12", status: "done", amount: 0 }),
    isCode(422, "invalid_amount"),
  );
  await assert.rejects(
    service.upsertCheckIn(alice.id, habit.id, { day: "2026-12-12", status: "done", amount: -2 }),
    isCode(422, "invalid_amount"),
  );
  await assert.rejects(
    service.upsertCheckIn(alice.id, habit.id, { day: "2026-12-12", status: "done", amount: 1.234 }),
    isCode(422, "invalid_amount"),
  );
  await assert.rejects(
    service.upsertCheckIn(alice.id, habit.id, { day: "2026-12-12", status: "skipped", amount: 2 }),
    isCode(422, "amount_not_allowed"),
  );
  await assert.rejects(
    service.upsertCheckIn(alice.id, habit.id, { day: "bad-day", status: "done", amount: 2 }),
    (err) => err.statusCode === 422 && err.code === "validation_error" && Boolean(err.details.fieldErrors.day),
  );
  await assert.rejects(
    service.upsertCheckIn(alice.id, habit.id, { status: "maybe" }),
    (err) => err.statusCode === 422 && err.code === "validation_error" && Boolean(err.details.fieldErrors.status),
  );

  // Yes/no habits never accept an amount.
  const yesNo = await service.createHabit(alice.id, {
    title: "Meditate",
    schedule: { effectiveFrom: "2026-12-01", skipsPerMonth: 2 },
    months: MONTHS,
  });
  const yesDone = await service.upsertCheckIn(alice.id, yesNo.id, { status: "done" });
  assert.equal(yesDone.amount, null);
  await assert.rejects(
    service.upsertCheckIn(alice.id, yesNo.id, { status: "done", amount: 1 }),
    isCode(422, "amount_not_allowed"),
  );
  await assert.rejects(
    service.upsertCheckIn(alice.id, yesNo.id, { status: "skipped", amount: 1 }),
    isCode(422, "amount_not_allowed"),
  );
  const yesSkipped = await service.upsertCheckIn(alice.id, yesNo.id, { status: "skipped" });
  assert.equal(yesSkipped.status, "skipped");

  // Get, list and delete + cross-account isolation.
  const fetched = await service.getCheckIn(alice.id, habit.id, backfillDay);
  assert.equal(fetched.day, backfillDay);
  const listed = await service.listCheckIns(alice.id, habit.id, { from: "2026-12-01", to: "2026-12-31" });
  assert.equal(listed.from, "2026-12-01");
  assert.equal(listed.to, "2026-12-31");
  assert.deepEqual(listed.checkIns.map((c) => c.day), [backfillDay, today]);
  assert.deepEqual(listed.skipBudget, { month: "2026-12", limit: 2, used: 0, remaining: 2 });

  const defaultRange = await service.listCheckIns(alice.id, habit.id);
  assert.equal(defaultRange.from, monthStartOf(today));
  assert.equal(defaultRange.to, lastDayOfMonth(today));
  await assert.rejects(
    service.listCheckIns(alice.id, habit.id, { from: "2025-01-01", to: "2026-12-31" }),
    (err) => err.statusCode === 422 && Boolean(err.details.fieldErrors.to),
  );
  await assert.rejects(
    service.listCheckIns(alice.id, habit.id, { from: "2026-12-31", to: "2026-12-01" }),
    (err) => err.statusCode === 422 && Boolean(err.details.fieldErrors.from),
  );

  await assert.rejects(service.getCheckIn(alice.id, habit.id, "2026-12-11"), isCode(404, "not_found"));
  await assert.rejects(service.deleteCheckIn(alice.id, habit.id, "2026-12-11"), isCode(404, "not_found"));
  const removed = await service.deleteCheckIn(alice.id, habit.id, backfillDay);
  assert.equal(removed.message, "Check-in deleted.");
  await assert.rejects(service.getCheckIn(alice.id, habit.id, backfillDay), isCode(404, "not_found"));

  await assert.rejects(service.upsertCheckIn(bob.id, habit.id, { status: "done", amount: 1 }), isCode(404, "not_found"));
  await assert.rejects(service.getCheckIn(bob.id, habit.id, today), isCode(404, "not_found"));
  await assert.rejects(service.listCheckIns(bob.id, habit.id), isCode(404, "not_found"));
  await assert.rejects(service.deleteCheckIn(bob.id, habit.id, today), isCode(404, "not_found"));
});

test("skip budget: exhausted skips return 409 with remaining count, done frees budget and a new month resets", async () => {
  const { service, habitRepo, alice, setNow } = await setup();
  const habit = await service.createHabit(alice.id, {
    title: "Meditate",
    schedule: { effectiveFrom: "2026-12-01", skipsPerMonth: 2 },
    months: MONTHS,
  });

  await service.upsertCheckIn(alice.id, habit.id, { day: "2026-12-02", status: "skipped" });
  await service.upsertCheckIn(alice.id, habit.id, { day: "2026-12-03", status: "skipped" });
  await assert.rejects(
    service.upsertCheckIn(alice.id, habit.id, { day: "2026-12-04", status: "skipped" }),
    (err) => {
      assert.equal(err.statusCode, 409);
      assert.equal(err.code, "skip_budget_exhausted");
      assert.deepEqual(err.details, { limit: 2, used: 3, remaining: 0, month: "2026-12" });
      return true;
    },
  );

  // Updating an existing day from skipped to skipped is not charged twice.
  const sameDay = await service.upsertCheckIn(alice.id, habit.id, { day: "2026-12-02", status: "skipped" });
  assert.equal(sameDay.status, "skipped");

  // Turning a skipped day into done frees one skip in the month.
  await service.upsertCheckIn(alice.id, habit.id, { day: "2026-12-02", status: "done" });
  const fourth = await service.upsertCheckIn(alice.id, habit.id, { day: "2026-12-04", status: "skipped" });
  assert.equal(fourth.status, "skipped");
  const listed = await service.listCheckIns(alice.id, habit.id, { from: "2026-12-01", to: "2026-12-31" });
  assert.equal(listed.skipBudget.used, 2);
  assert.equal(listed.skipBudget.remaining, 0);

  // A new calendar month starts a fresh budget.
  setNow(new Date("2027-01-05T12:00:00.000Z"));
  const jan = await service.upsertCheckIn(alice.id, habit.id, { day: "2027-01-02", status: "skipped" });
  assert.equal(jan.day, "2027-01-02");

  // Database trigger errors map to the same stable code/details when they race.
  const dbError = new Error("skip budget exhausted: 3 of 2 skips used in 2026-12");
  dbError.name = "DriverAdapterError";
  const mapped = mapPrismaError(dbError);
  assert.equal(mapped.statusCode, 409);
  assert.equal(mapped.code, "skip_budget_exhausted");
  assert.deepEqual(mapped.details, { limit: 2, used: 3, remaining: 0, month: "2026-12" });
  assert.equal(JSON.stringify(mapped.details).includes("skips used"), false);
});

test("archived habits/goals reject new check-ins but keep existing ones editable; paused days allow optional check-ins", async () => {
  const { service, todayService, habitRepo, alice } = await setup();
  const today = appDay(new Date("2026-12-21T12:00:00.000Z"), "Africa/Douala");
  const habit = await service.createHabit(alice.id, {
    title: "Walk",
    schedule: { effectiveFrom: "2026-12-01", skipsPerMonth: 2 },
    months: MONTHS,
  });
  await service.upsertCheckIn(alice.id, habit.id, { day: "2026-12-05", status: "done" });

  await service.updateHabit(alice.id, habit.id, { archived: true });
  await assert.rejects(
    service.upsertCheckIn(alice.id, habit.id, { day: "2026-12-06", status: "done" }),
    isCode(409, "habit_archived"),
  );
  // Existing check-in can still be edited while archived.
  const edited = await service.upsertCheckIn(alice.id, habit.id, { day: "2026-12-05", status: "skipped" });
  assert.equal(edited.status, "skipped");
  // Archiving also hides an existing check-in today from Today (and habit is not listed).
  const todayAfterArchive = await todayService.getToday(alice.id);
  assert.equal(todayAfterArchive.habits.some((h) => h.id === habit.id), false);

  await service.updateHabit(alice.id, habit.id, { archived: false });
  const under = await service.createHabit(alice.id, {
    title: "Under archived goal",
    schedule: { effectiveFrom: "2026-12-01", skipsPerMonth: 2 },
    months: MONTHS,
  });
  const goal = habitRepo.goals.get(under.goalId);
  goal.archivedAt = new Date();
  await assert.rejects(
    service.upsertCheckIn(alice.id, under.id, { day: "2026-12-06", status: "done" }),
    isCode(409, "goal_archived"),
  );
  assert.equal((await todayService.getToday(alice.id)).habits.some((h) => h.id === under.id), false);

  // Paused days are absent from Today but optional check-ins are accepted.
  const paused = await service.createHabit(alice.id, {
    title: "Paused thing",
    schedule: { effectiveFrom: today, paused: true },
    months: MONTHS,
  });
  const today1 = await todayService.getToday(alice.id);
  assert.equal(today1.habits.some((h) => h.id === paused.id), false);
  const optional = await service.upsertCheckIn(alice.id, paused.id, { status: "done" });
  assert.equal(optional.day, today);
});

test("Today returns diary day, expected habits, today's check-in and skip budget", async () => {
  const { service, todayService, alice, bob, setNow } = await setup();
  const today = appDay(new Date("2026-12-21T12:00:00.000Z"), "Africa/Douala");
  const habit = await service.createHabit(alice.id, {
    title: "Run",
    schedule: { effectiveFrom: "2026-12-01", unit: "km", targetAmount: 5, skipsPerMonth: 3 },
    months: MONTHS,
  });

  const before = await todayService.getToday(alice.id);
  assert.equal(before.diaryDay, today);
  assert.equal(before.timezone, "Africa/Douala");
  assert.equal(before.habits.length, 1);
  const card = before.habits[0];
  assert.equal(card.id, habit.id);
  assert.equal(card.title, "Run");
  assert.equal(card.expected, true);
  assert.equal(card.currentSchedule.effectiveFrom, "2026-12-01");
  assert.equal(card.currentSchedule.unit, "km");
  assert.equal(card.todayCheckIn, null);
  assert.deepEqual(card.skipBudget, { month: "2026-12", limit: 3, used: 0, remaining: 3 });
  assert.equal(card.months, undefined);

  await service.upsertCheckIn(alice.id, habit.id, { status: "done", amount: 5 });
  const after = await todayService.getToday(alice.id);
  assert.equal(after.habits[0].todayCheckIn.status, "done");
  assert.equal(after.habits[0].todayCheckIn.amount, 5);
  assert.equal(after.habits[0].todayCheckIn.day, today);

  // Another user's Today is empty.
  assert.deepEqual((await todayService.getToday(bob.id)).habits, []);

  // Diary day rolls over at 03:00 local time (Africa/Douala = UTC+1).
  // 02:59 local on Dec 22 (01:59 UTC) is still Dec 21's diary day.
  setNow(new Date("2026-12-22T01:59:00.000Z"));
  const preRollover = await todayService.getToday(alice.id);
  assert.equal(preRollover.diaryDay, "2026-12-21");
  // 03:00 local on Dec 22 (02:00 UTC) starts Dec 22.
  setNow(new Date("2026-12-22T02:00:00.000Z"));
  const postRollover = await todayService.getToday(alice.id);
  assert.equal(postRollover.diaryDay, "2026-12-22");
  assert.equal(postRollover.habits[0].todayCheckIn, null);
});

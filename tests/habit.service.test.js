import test from "node:test";
import assert from "node:assert/strict";
import { HabitService } from "../src/services/habit.service.js";
import { FakeAuthRepo } from "./helpers/fake-auth-repo.js";
import { FakeHabitRepo } from "./helpers/fake-habit-repo.js";
import { appDay } from "../src/lib/diary-day.js";
import { addMonths, monthStartOf } from "../src/lib/date-only.js";

async function setup({ instant = new Date("2026-12-21T12:00:00.000Z"), timezone = "Africa/Douala" } = {}) {
  const authRepo = new FakeAuthRepo();
  await authRepo.createUser({ email: "alice@example.com", name: "Alice", passwordHash: "hash" });
  const alice = await authRepo.findUserByEmail("alice@example.com");
  if (timezone !== alice.timezone) await authRepo.updateUser(alice.id, { timezone });
  const bob = await authRepo.createUser({ email: "bob@example.com", name: "Bob", passwordHash: "hash" });

  const habitRepo = new FakeHabitRepo();
  const service = new HabitService(habitRepo, authRepo, { now: () => instant });
  return { authRepo, habitRepo, service, alice, bob, instant };
}

const MONTHS = [
  { description: " Build the routine " },
  { description: "Run 5 km three times a week" },
  { description: "Complete a 10 km run" },
];

test("createHabit creates habit + first schedule + monthly plan atomically in a default goal", async () => {
  const { habitRepo, service, alice } = await setup();
  const today = appDay(new Date("2026-12-21T12:00:00.000Z"), "Africa/Douala");
  const firstMonth = monthStartOf(today);

  const habit = await service.createHabit(alice.id, {
    title: "  Morning run  ",
    schedule: { timesPerWeek: 3, unit: " km ", targetAmount: 5, skipsPerMonth: 1 },
    months: MONTHS,
  });

  assert.equal(habit.title, "Morning run");
  assert.equal(habit.goal.title, "My 2026 habits");
  assert.equal(habit.goal.year, 2026);
  assert.equal(habit.currentSchedule.effectiveFrom, today);
  assert.equal(habit.currentSchedule.timesPerWeek, 3);
  assert.equal(habit.currentSchedule.unit, "km");
  assert.equal(habit.currentSchedule.targetAmount, 5);
  assert.equal(habit.currentSchedule.skipsPerMonth, 1);
  assert.equal(habit.currentSchedule.paused, false);
  assert.deepEqual(
    habit.months.map((m) => ({ month: m.month, description: m.description, completedAt: m.completedAt })),
    [
      { month: firstMonth, description: "Build the routine", completedAt: null },
      { month: addMonths(firstMonth, 1), description: "Run 5 km three times a week", completedAt: null },
      { month: addMonths(firstMonth, 2), description: "Complete a 10 km run", completedAt: null },
    ],
  );
  assert.equal(habit.schedules.length, 1);

  // A second habit without goalId reuses the same default goal for the year.
  const second = await service.createHabit(alice.id, {
    title: "Evening walk",
    months: [{ description: "Walk after dinner" }],
  });
  assert.equal(second.goalId, habit.goalId);
  assert.equal(habitRepo.goals.size, 1);
  assert.equal(second.currentSchedule.timesPerWeek, 7);
  assert.equal(second.currentSchedule.unit, null);
  assert.equal(second.currentSchedule.targetAmount, null);
  assert.equal(second.currentSchedule.skipsPerMonth, 2);
});

test("createHabit derives the plan year and start month from the diary day (03:00 rule)", async () => {
  // 00:30 local on Jan 1 is still Dec 31's diary day in Africa/Douala.
  const instant = new Date("2026-12-31T23:30:00.000Z");
  const { service, alice } = await setup({ instant });
  const habit = await service.createHabit(alice.id, {
    title: "New year reading",
    months: [{ description: "January" }, { description: "February" }],
  });

  const today = appDay(instant, "Africa/Douala");
  assert.equal(today, "2026-12-31");
  assert.equal(habit.goal.year, 2026);
  assert.equal(habit.goal.title, "My 2026 habits");
  assert.equal(habit.currentSchedule.effectiveFrom, "2026-12-31");
  assert.deepEqual(habit.months.map((m) => m.month), ["2026-12-01", "2027-01-01"]);
});

test("createHabit accepts explicit owned goal and milestone, and rejects foreign or archived ones", async () => {
  const { habitRepo, service, alice, bob } = await setup();
  const goal = habitRepo.seedGoal(alice.id, { title: "Read more", year: 2026 });
  const milestone = habitRepo.seedMilestone(goal.id, {
    title: "Read 12 books",
    description: "One book a month with notes",
  });
  const archivedGoal = habitRepo.seedGoal(alice.id, { title: "Old goal", archivedAt: new Date() });
  const bobGoal = habitRepo.seedGoal(bob.id, { title: "Bob goal" });
  const otherMilestone = habitRepo.seedMilestone(bobGoal.id, { title: "Bob milestone" });

  const habit = await service.createHabit(alice.id, {
    title: "Read daily",
    goalId: goal.id,
    milestoneId: milestone.id,
    months: [{ description: "Finish two books" }],
  });
  assert.equal(habit.goal.id, goal.id);
  assert.equal(habit.goal.title, "Read more");
  assert.equal(habit.milestone.description, "One book a month with notes");
  assert.equal(habit.milestoneId, milestone.id);
  assert.equal(habitRepo.goals.size, 3); // no default goal created

  await assert.rejects(
    service.createHabit(alice.id, {
      title: "Archived goal habit",
      goalId: archivedGoal.id,
      months: [{ description: "Summary" }],
    }),
    (err) => err.statusCode === 422 && err.details?.fieldErrors?.goalId?.length > 0,
  );
  await assert.rejects(
    service.createHabit(alice.id, {
      title: "Foreign goal habit",
      goalId: bobGoal.id,
      months: [{ description: "Summary" }],
    }),
    (err) => err.statusCode === 404 && err.code === "not_found",
  );
  await assert.rejects(
    service.createHabit(alice.id, {
      title: "Mismatched milestone",
      goalId: goal.id,
      milestoneId: otherMilestone.id,
      months: [{ description: "Summary" }],
    }),
    (err) => err.statusCode === 422 && err.details?.fieldErrors?.milestoneId?.length > 0,
  );
  await assert.rejects(
    service.createHabit(alice.id, {
      title: "Milestone without goal",
      milestoneId: milestone.id,
      months: [{ description: "Summary" }],
    }),
    (err) => err.statusCode === 422 && err.details?.fieldErrors?.milestoneId?.length > 0,
  );
  assert.equal(habitRepo.habits.size, 1);
});

test("createHabit validates months, title, schedule fields and effectiveFrom", async () => {
  const { service, alice } = await setup();
  const cases = [
    [{ title: "Habit", months: [] }, "months"],
    [{ title: "Habit", months: Array.from({ length: 13 }, () => ({ description: "x" })) }, "months"],
    [{ title: "Habit", months: [null] }, "months[0].description"],
    [{ title: "Habit", months: [{ description: "   " }] }, "months[0].description"],
    [{ title: "Habit", months: [{ description: "x".repeat(2001) }] }, "months[0].description"],
    [{ title: "   ", months: MONTHS }, "title"],
    [{ title: "Habit", months: MONTHS, schedule: { timesPerWeek: 8 } }, "schedule.timesPerWeek"],
    [{ title: "Habit", months: MONTHS, schedule: { timesPerWeek: 1.5 } }, "schedule.timesPerWeek"],
    [{ title: "Habit", months: MONTHS, schedule: { skipsPerMonth: 32 } }, "schedule.skipsPerMonth"],
    [{ title: "Habit", months: MONTHS, schedule: { paused: "yes" } }, "schedule.paused"],
    [{ title: "Habit", months: MONTHS, schedule: { unit: "km" } }, "schedule.targetAmount"],
    [{ title: "Habit", months: MONTHS, schedule: { targetAmount: 5 } }, "schedule.unit"],
    [{ title: "Habit", months: MONTHS, schedule: { unit: "km", targetAmount: 0 } }, "schedule.targetAmount"],
    [{ title: "Habit", months: MONTHS, schedule: { unit: "km", targetAmount: -1 } }, "schedule.targetAmount"],
    [{ title: "Habit", months: MONTHS, schedule: { unit: "km", targetAmount: 1.234 } }, "schedule.targetAmount"],
    [{ title: "Habit", months: MONTHS, schedule: { unit: "km", targetAmount: 5, effectiveFrom: "2026-02-30" } }, "schedule.effectiveFrom"],
    [{ title: "Habit", months: MONTHS, schedule: { effectiveFrom: "2027-01-01" } }, "schedule.effectiveFrom"],
    [{ title: "Habit", months: MONTHS, goalId: 1.5 }, "goalId"],
  ];

  for (const [input, field] of cases) {
    await assert.rejects(
      service.createHabit(alice.id, input),
      (err) =>
        err.statusCode === 422 &&
        err.code === "validation_error" &&
        Array.isArray(err.details?.fieldErrors?.[field]) &&
        err.details.fieldErrors[field].length > 0,
      `expected 422 on ${field} for ${JSON.stringify(input)}`,
    );
  }
});

test("listHabits returns only active owned habits and includes paused ones", async () => {
  const { habitRepo, service, alice, bob } = await setup();
  const active = await service.createHabit(alice.id, {
    title: "Active",
    schedule: { paused: true },
    months: [{ description: "One" }],
  });
  const archived = await service.createHabit(alice.id, {
    title: "Archived",
    months: [{ description: "One" }],
  });
  await service.updateHabit(alice.id, archived.id, { archived: true });

  const archivedGoal = habitRepo.seedGoal(alice.id, {
    title: "Old goal",
    archivedAt: new Date("2026-01-01T00:00:00.000Z"),
  });
  await habitRepo.createHabit({
    userId: alice.id,
    year: 2026,
    goalId: archivedGoal.id,
    title: "Under archived goal",
    schedule: { effectiveFrom: new Date(), timesPerWeek: 7, unit: null, targetAmount: null, skipsPerMonth: 2, paused: false },
    months: [{ month: new Date(), description: "x" }],
  });
  await service.createHabit(bob.id, { title: "Bob's", months: [{ description: "One" }] });

  const activeList = await service.listHabits(alice.id);
  assert.deepEqual(activeList.map((h) => h.title), ["Active"]);
  assert.equal(activeList[0].id, active.id);
  assert.equal(activeList[0].currentSchedule.paused, true);
  assert.equal(activeList[0].schedules, undefined);
  assert.equal(activeList[0].months.length, 1);

  const all = await service.listHabits(alice.id, { includeArchived: true });
  assert.deepEqual(all.map((h) => h.title), ["Active", "Archived", "Under archived goal"]);

  assert.equal((await service.listHabits(bob.id)).length, 1);
});

test("updateMonth edits description and toggles completion; preserves original completion time", async () => {
  let now = new Date("2026-12-21T12:00:00.000Z");
  const authRepo = new FakeAuthRepo();
  await authRepo.createUser({ email: "alice@example.com", passwordHash: "hash" });
  const alice = await authRepo.findUserByEmail("alice@example.com");
  const habitRepo = new FakeHabitRepo();
  const service = new HabitService(habitRepo, authRepo, { now: () => now });

  const habit = await service.createHabit(alice.id, {
    title: "Run",
    months: [{ description: "First" }, { description: "Second" }],
  });
  const [first, second] = habit.months;

  const completed = await service.updateMonth(alice.id, habit.id, first.id, { completed: true });
  assert.equal(completed.completedAt.getTime(), now.getTime());
  assert.equal(completed.description, "First");

  now = new Date("2026-12-22T12:00:00.000Z");
  const edited = await service.updateMonth(alice.id, habit.id, first.id, {
    description: "  Updated summary  ",
    completed: true,
  });
  assert.equal(edited.description, "Updated summary");
  assert.equal(edited.completedAt.getTime(), new Date("2026-12-21T12:00:00.000Z").getTime());

  const cleared = await service.updateMonth(alice.id, habit.id, first.id, { completed: false });
  assert.equal(cleared.completedAt, null);
  assert.equal(cleared.description, "Updated summary");

  await assert.rejects(
    service.updateMonth(alice.id, habit.id, second.id, {}),
    (err) => err.statusCode === 422 && err.details?.fieldErrors?.request?.length > 0,
  );
  await assert.rejects(
    service.updateMonth(alice.id, habit.id, second.id, { description: " " }),
    (err) => err.statusCode === 422 && err.details?.fieldErrors?.description?.length > 0,
  );
  await assert.rejects(
    service.updateMonth(alice.id, habit.id, 9999, { completed: true }),
    (err) => err.statusCode === 404 && err.code === "not_found",
  );
});

test("habits are isolated per owner; archive, update and delete work on owned records only", async () => {
  const { service, alice, bob } = await setup();
  const habit = await service.createHabit(alice.id, {
    title: "Run",
    months: [{ description: "First" }],
  });

  await assert.rejects(
    service.getHabit(bob.id, habit.id),
    (err) => err.statusCode === 404 && err.code === "not_found",
  );
  await assert.rejects(
    service.updateHabit(bob.id, habit.id, { title: "Stolen" }),
    (err) => err.statusCode === 404,
  );
  await assert.rejects(
    service.updateMonth(bob.id, habit.id, habit.months[0].id, { completed: true }),
    (err) => err.statusCode === 404,
  );
  await assert.rejects(
    service.deleteHabit(bob.id, habit.id),
    (err) => err.statusCode === 404,
  );

  const detail = await service.getHabit(alice.id, habit.id);
  assert.equal(detail.schedules.length, 1);
  assert.equal(detail.months[0].description, "First");

  const renamed = await service.updateHabit(alice.id, habit.id, { title: "  Morning run " });
  assert.equal(renamed.title, "Morning run");
  assert.equal(renamed.archivedAt, null);

  await assert.rejects(
    service.updateHabit(alice.id, habit.id, {}),
    (err) => err.statusCode === 422 && err.details?.fieldErrors?.request?.length > 0,
  );
  await assert.rejects(
    service.updateHabit(alice.id, habit.id, { archived: "yes" }),
    (err) => err.statusCode === 422 && err.details?.fieldErrors?.archived?.length > 0,
  );

  const archived = await service.updateHabit(alice.id, habit.id, { archived: true });
  assert.ok(archived.archivedAt instanceof Date);
  const unarchived = await service.updateHabit(alice.id, habit.id, { archived: false });
  assert.equal(unarchived.archivedAt, null);

  const deleted = await service.deleteHabit(alice.id, habit.id);
  assert.deepEqual(deleted, { message: "Habit deleted." });
  await assert.rejects(service.getHabit(alice.id, habit.id), (err) => err.statusCode === 404);
});

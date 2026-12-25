import test from "node:test";
import assert from "node:assert/strict";
import { HabitService } from "../src/services/habit.service.js";
import { GoalService } from "../src/services/goal.service.js";
import { MilestoneService } from "../src/services/milestone.service.js";
import { TaskService } from "../src/services/task.service.js";
import { JournalService } from "../src/services/journal.service.js";
import { TodayService } from "../src/services/today.service.js";
import { FakeAuthRepo } from "./helpers/fake-auth-repo.js";
import { FakeHabitRepo } from "./helpers/fake-habit-repo.js";
import { FakeJournalRepo } from "./helpers/fake-journal-repo.js";
import { appDay } from "../src/lib/diary-day.js";
import { addDays } from "../src/lib/date-only.js";
import { mapPrismaError } from "../src/lib/prisma-errors.js";

const NOW = new Date("2026-12-21T12:00:00.000Z");
const MONTHS = [{ description: "Keep going" }];

async function setup({ instant = NOW } = {}) {
  const authRepo = new FakeAuthRepo();
  await authRepo.createUser({ email: "alice@example.com", name: "Alice", passwordHash: "hash" });
  const alice = await authRepo.findUserByEmail("alice@example.com");
  const bob = await authRepo.createUser({ email: "bob@example.com", name: "Bob", passwordHash: "hash" });

  const habitRepo = new FakeHabitRepo();
  const journalRepo = new FakeJournalRepo();
  let now = instant;
  const clock = { now: () => now };
  return {
    alice,
    bob,
    habitRepo,
    journalRepo,
    journalService: new JournalService(journalRepo, authRepo, clock),
    habitService: new HabitService(habitRepo, authRepo, clock),
    goalService: new GoalService(habitRepo, authRepo, clock),
    milestoneService: new MilestoneService(habitRepo, authRepo, clock),
    taskService: new TaskService(habitRepo, authRepo, clock),
    todayService: new TodayService(habitRepo, habitRepo, journalRepo, authRepo, clock),
    setNow(value) { now = value; },
  };
}

const isCode = (statusCode, code) => (err) =>
  err.statusCode === statusCode && err.code === code;

const isFieldError = (field) => (err) =>
  err.statusCode === 422 &&
  err.code === "validation_error" &&
  Boolean(err.details?.fieldErrors?.[field]);

test("journal: upsert preserves body and createdAt, blank clears, future rejected, month browse and isolation", async () => {
  const { alice, bob, journalService, setNow } = await setup();
  const today = appDay(NOW, "Africa/Douala");

  assert.equal(await journalService.getEntry(alice.id, today), null);

  const body = "  Line one\nLine two  ";
  const created = await journalService.saveEntry(alice.id, today, body);
  assert.equal(created.day, today);
  assert.equal(created.body, body);
  assert.ok(created.createdAt);
  assert.equal(created.updatedAt, created.createdAt);

  const updated = await journalService.saveEntry(alice.id, today, "Updated note");
  assert.equal(updated.body, "Updated note");
  assert.equal(updated.createdAt, created.createdAt);
  assert.ok(updated.updatedAt >= created.updatedAt);

  // Default day is the current diary day (03:00 local rollover, Africa/Douala = UTC+1).
  setNow(new Date("2026-12-21T12:00:00.000Z"));
  const defaultDay = await journalService.saveEntry(alice.id, undefined, "Default day");
  assert.equal(defaultDay.day, today);

  const pastDay = addDays(today, -3);
  const backfilled = await journalService.saveEntry(alice.id, pastDay, "Backfill");
  assert.equal(backfilled.day, pastDay);

  const futureDay = addDays(today, 1);
  await assert.rejects(
    journalService.saveEntry(alice.id, futureDay, "Future"),
    isCode(422, "journal_day_in_future"),
  );
  await assert.rejects(
    journalService.getEntry(alice.id, futureDay),
    isCode(422, "journal_day_in_future"),
  );

  const month = today.slice(0, 7);
  const listed = await journalService.listMonth(alice.id, month);
  assert.equal(listed.month, month);
  assert.deepEqual(listed.entries.map((entry) => entry.day), [pastDay, today]);
  assert.ok(listed.entries.every((entry) => entry.updatedAt));

  // Another account cannot see Alice's entry and has an independent entry.
  assert.equal(await journalService.getEntry(bob.id, today), null);
  const bobList = await journalService.listMonth(bob.id, month);
  assert.deepEqual(bobList.entries, []);
  await assert.rejects(
    journalService.deleteEntry(bob.id, pastDay),
    isCode(404, "not_found"),
  );

  // Whitespace-only save deletes the entry (existing or absent).
  const cleared = await journalService.saveEntry(alice.id, today, "   \n ");
  assert.equal(cleared, null);
  assert.equal(await journalService.getEntry(alice.id, today), null);
  const noopClear = await journalService.saveEntry(alice.id, today, "\t");
  assert.equal(noopClear, null);

  // Explicit delete removes the entry and returns 404 when missing.
  const removed = await journalService.deleteEntry(alice.id, pastDay);
  assert.equal(removed.message, "Journal entry deleted.");
  await assert.rejects(
    journalService.deleteEntry(alice.id, pastDay),
    isCode(404, "not_found"),
  );

  // Default month list covers the current diary month.
  const defaultMonth = await journalService.listMonth(alice.id, undefined);
  assert.equal(defaultMonth.month, month);

  // 02:59 local on Dec 22 (01:59 UTC) is still Dec 21's diary day.
  setNow(new Date("2026-12-22T01:59:00.000Z"));
  const preRollover = await journalService.saveEntry(alice.id, undefined, "Late night");
  assert.equal(preRollover.day, "2026-12-21");
  // 03:00 local starts Dec 22.
  setNow(new Date("2026-12-22T02:00:00.000Z"));
  const postRollover = await journalService.saveEntry(alice.id, undefined, "Early morning");
  assert.equal(postRollover.day, "2026-12-22");
});

test("journal validation: body and day/month errors use fieldErrors", async () => {
  const { alice, journalService } = await setup();
  const today = appDay(NOW, "Africa/Douala");

  await assert.rejects(
    journalService.saveEntry(alice.id, today, undefined),
    isFieldError("body"),
  );
  await assert.rejects(
    journalService.saveEntry(alice.id, today, 42),
    isFieldError("body"),
  );
  await assert.rejects(
    journalService.saveEntry(alice.id, today, "x".repeat(20001)),
    isFieldError("body"),
  );
  await assert.rejects(
    journalService.saveEntry(alice.id, "2026-02-30", "text"),
    isFieldError("day"),
  );
  await assert.rejects(
    journalService.listMonth(alice.id, "2026-13"),
    isFieldError("month"),
  );
});

test("journal trigger error maps to stable journal_day_in_future code", () => {
  const dbError = new Error("journal day 2026-12-22 is in the future (diary day for Africa/Douala is 2026-12-21)");
  dbError.name = "DriverAdapterError";
  const mapped = mapPrismaError(dbError);
  assert.equal(mapped.statusCode, 422);
  assert.equal(mapped.code, "journal_day_in_future");
  assert.equal(JSON.stringify(mapped.details ?? {}).includes("2026-12-22"), false);
});

test("Today includes due/overdue tasks, today's journal entry and progress highlights", async () => {
  const {
    alice,
    bob,
    habitService,
    goalService,
    milestoneService,
    taskService,
    journalService,
    todayService,
  } = await setup();
  const today = appDay(NOW, "Africa/Douala");
  const yesterday = addDays(today, -1);
  const tomorrow = addDays(today, 1);

  const goal = await goalService.createGoal(alice.id, { title: "Read more books" });
  const overdueMs = await milestoneService.createMilestone(alice.id, goal.id, {
    title: "Overdue milestone",
    dueDate: addDays(today, -2),
  });
  const todayMs = await milestoneService.createMilestone(alice.id, goal.id, {
    title: "Due today milestone",
    dueDate: today,
  });
  const upcomingMs = await milestoneService.createMilestone(alice.id, goal.id, {
    title: "Upcoming milestone",
    dueDate: tomorrow,
  });
  const completedMs = await milestoneService.createMilestone(alice.id, goal.id, {
    title: "Completed milestone",
    dueDate: yesterday,
  });
  await milestoneService.updateMilestone(alice.id, completedMs.id, { completed: true });

  const overdueTask = await taskService.createTask(alice.id, goal.id, {
    title: "Overdue task",
    dueDate: addDays(today, -2),
    milestoneId: overdueMs.id,
  });
  const todayTask = await taskService.createTask(alice.id, goal.id, {
    title: "Today task",
    dueDate: today,
    milestoneId: todayMs.id,
  });
  await taskService.createTask(alice.id, goal.id, { title: "Upcoming task", dueDate: tomorrow });
  await taskService.createTask(alice.id, goal.id, { title: "No due date" });
  const completedTask = await taskService.createTask(alice.id, goal.id, {
    title: "Completed overdue task",
    dueDate: addDays(today, -3),
  });
  await taskService.updateTask(alice.id, completedTask.id, { completed: true });

  // Tasks and milestones under an archived goal are excluded from Today.
  const archivedGoal = await goalService.createGoal(alice.id, { title: "Old goal" });
  const archivedMs = await milestoneService.createMilestone(alice.id, archivedGoal.id, {
    title: "Archived milestone",
    dueDate: addDays(today, -1),
  });
  await taskService.createTask(alice.id, archivedGoal.id, {
    title: "Archived goal task",
    dueDate: addDays(today, -1),
  });
  await goalService.updateGoal(alice.id, archivedGoal.id, { archived: true });

  const habit = await habitService.createHabit(alice.id, {
    title: "Run",
    schedule: { effectiveFrom: addDays(today, -5), skipsPerMonth: 2 },
    months: MONTHS,
  });
  await habitService.upsertCheckIn(alice.id, habit.id, { status: "done" });
  await journalService.saveEntry(alice.id, today, "Today's note");

  const view = await todayService.getToday(alice.id);
  assert.equal(view.diaryDay, today);
  assert.equal(view.tasks.length, 2);
  assert.deepEqual(view.tasks.map((task) => task.id), [overdueTask.id, todayTask.id]);
  assert.equal(view.tasks[0].goalTitle, "Read more books");
  assert.equal(view.tasks[0].milestoneTitle, overdueMs.title);
  assert.equal(view.tasks[1].milestoneTitle, todayMs.title);

  assert.equal(view.journalEntry.day, today);
  assert.equal(view.journalEntry.body, "Today's note");

  assert.deepEqual(view.highlights.habits, { expected: 1, done: 1, skipped: 0 });
  assert.equal(view.highlights.milestones.total, 4);
  assert.equal(view.highlights.milestones.completed, 1);
  assert.deepEqual(view.highlights.milestones.overdue, [{
    id: overdueMs.id,
    goalId: goal.id,
    goalTitle: "Read more books",
    title: "Overdue milestone",
    description: null,
    dueDate: addDays(today, -2),
  }]);
  assert.deepEqual(view.highlights.milestones.dueToday.map((m) => m.id), [todayMs.id]);
  assert.deepEqual(view.highlights.milestones.upcoming.map((m) => m.id), [upcomingMs.id]);

  // Another user's Today has no tasks, journal entry or highlights from Alice.
  const bobView = await todayService.getToday(bob.id);
  assert.deepEqual(bobView.habits, []);
  assert.deepEqual(bobView.tasks, []);
  assert.equal(bobView.journalEntry, null);
  assert.deepEqual(bobView.highlights, {
    habits: { expected: 0, done: 0, skipped: 0 },
    milestones: { total: 0, completed: 0, overdue: [], dueToday: [], upcoming: [] },
  });
});

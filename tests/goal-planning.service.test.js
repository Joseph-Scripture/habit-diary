import test from "node:test";
import assert from "node:assert/strict";
import { GoalService } from "../src/services/goal.service.js";
import { MilestoneService } from "../src/services/milestone.service.js";
import { TaskService } from "../src/services/task.service.js";
import { HabitService } from "../src/services/habit.service.js";
import { FakeAuthRepo } from "./helpers/fake-auth-repo.js";
import { FakeHabitRepo } from "./helpers/fake-habit-repo.js";
import { appDay } from "../src/lib/diary-day.js";

const NOW = new Date("2026-12-21T12:00:00.000Z");
const MONTHS = [{ description: "Keep going" }];

async function setup({ instant = NOW, timezone = "Africa/Douala" } = {}) {
  const authRepo = new FakeAuthRepo();
  await authRepo.createUser({ email: "alice@example.com", name: "Alice", passwordHash: "hash" });
  const alice = await authRepo.findUserByEmail("alice@example.com");
  if (timezone !== alice.timezone) await authRepo.updateUser(alice.id, { timezone });
  const bob = await authRepo.createUser({ email: "bob@example.com", name: "Bob", passwordHash: "hash" });

  const repo = new FakeHabitRepo();
  let now = instant;
  const clock = { now: () => now };
  const goalService = new GoalService(repo, authRepo, clock);
  const milestoneService = new MilestoneService(repo, authRepo, clock);
  const taskService = new TaskService(repo, authRepo, clock);
  const habitService = new HabitService(repo, authRepo, clock);
  return {
    repo,
    alice,
    bob,
    goalService,
    milestoneService,
    taskService,
    habitService,
    setNow(value) { now = value; },
  };
}

const isCode = (statusCode, code) => (err) =>
  err.statusCode === statusCode && err.code === code;

const isFieldError = (field) => (err) =>
  err.statusCode === 422 &&
  err.code === "validation_error" &&
  Boolean(err.details?.fieldErrors?.[field]);

test("goals: create, year default, list filters/pagination, counts and hidden default goal", async () => {
  const { goalService, habitService, alice, bob } = await setup();
  const today = appDay(NOW, "Africa/Douala");
  const year = Number(today.slice(0, 4));

  const created = await goalService.createGoal(alice.id, {
    title: "  Read more books  ",
    description: "  One book a month  ",
  });
  assert.equal(created.title, "Read more books");
  assert.equal(created.description, "One book a month");
  assert.equal(created.year, year);
  assert.equal(created.isDefault, false);
  assert.equal(created.archivedAt, null);
  assert.deepEqual(created.counts, {
    milestones: 0,
    habits: 0,
    tasks: 0,
    checkIns: 0,
    schedules: 0,
  });

  // Blank descriptions normalize to null.
  const blankDescription = await goalService.createGoal(alice.id, {
    title: "Run",
    description: "   ",
    year: 2027,
  });
  assert.equal(blankDescription.description, null);
  assert.equal(blankDescription.year, 2027);

  // A habit created without goalId lives in the hidden default goal, excluded from goals API.
  const habit = await habitService.createHabit(alice.id, {
    title: "Hidden default habit",
    months: MONTHS,
  });
  assert.equal(habit.goal.isDefault, true);
  assert.equal((await goalService.listGoals(alice.id)).items.some((g) => g.id === habit.goalId), false);
  await assert.rejects(goalService.getGoal(alice.id, habit.goalId), isCode(404, "not_found"));
  await assert.rejects(goalService.updateGoal(alice.id, habit.goalId, { archived: true }), isCode(404, "not_found"));
  await assert.rejects(goalService.deleteGoal(alice.id, habit.goalId), isCode(404, "not_found"));

  // Add children to the visible goal and check counts.
  const ownedHabit = await habitService.createHabit(alice.id, {
    title: "Read nightly",
    goalId: created.id,
    months: MONTHS,
  });
  await habitService.upsertCheckIn(alice.id, ownedHabit.id, { day: today, status: "done" });
  const card = (await goalService.listGoals(alice.id, { year })).items.find((g) => g.id === created.id);
  assert.equal(card.counts.habits, 1);
  assert.equal(card.counts.schedules, 1);
  assert.equal(card.counts.checkIns, 1);

  // Year filter and default active status.
  assert.equal((await goalService.listGoals(alice.id, { year: 2027 })).items.length, 1);
  assert.equal((await goalService.listGoals(alice.id, { year: 2027 })).items[0].title, "Run");
  assert.equal((await goalService.listGoals(alice.id, { year: 2030 })).items.length, 0);
  await assert.rejects(goalService.listGoals(alice.id, { year: 2025 }), isFieldError("year"));

  // Pagination exposes an opaque cursor.
  const page1 = await goalService.listGoals(alice.id, { limit: 1 });
  assert.equal(page1.items.length, 1);
  assert.equal(page1.items[0].year, 2027);
  assert.ok(page1.nextCursor);
  const page2 = await goalService.listGoals(alice.id, { limit: 1, cursor: page1.nextCursor });
  assert.equal(page2.items.length, 1);
  assert.equal(page2.items[0].id, created.id);
  assert.equal(page2.nextCursor, null);
  await assert.rejects(goalService.listGoals(alice.id, { limit: 0 }), isFieldError("limit"));
  await assert.rejects(goalService.listGoals(alice.id, { limit: 101 }), isFieldError("limit"));
  await assert.rejects(goalService.listGoals(alice.id, { cursor: "not-a-cursor" }), isFieldError("cursor"));

  // Another user sees nothing.
  assert.deepEqual((await goalService.listGoals(bob.id)).items, []);
  await assert.rejects(goalService.getGoal(bob.id, created.id), isCode(404, "not_found"));
});

test("goals: update, archive/unarchive, archived filter and cascading delete", async () => {
  const { goalService, milestoneService, taskService, habitService, repo, alice, bob } = await setup();
  const goal = await goalService.createGoal(alice.id, { title: "Fitness", description: "Move", year: 2026 });

  const updated = await goalService.updateGoal(alice.id, goal.id, {
    title: "  Fitness 2026  ",
    description: null,
    year: 2028,
  });
  assert.equal(updated.title, "Fitness 2026");
  assert.equal(updated.description, null);
  assert.equal(updated.year, 2028);
  await assert.rejects(goalService.updateGoal(alice.id, goal.id, {}), isFieldError("request"));
  await assert.rejects(goalService.updateGoal(alice.id, goal.id, { title: "   " }), isFieldError("title"));
  await assert.rejects(goalService.updateGoal(alice.id, goal.id, { year: 2101 }), isFieldError("year"));
  await assert.rejects(goalService.updateGoal(bob.id, goal.id, { title: "Mine" }), isCode(404, "not_found"));

  const archived = await goalService.updateGoal(alice.id, goal.id, { archived: true });
  assert.ok(archived.archivedAt);
  const archivedAgain = await goalService.updateGoal(alice.id, goal.id, { archived: true });
  assert.equal(archivedAgain.archivedAt, archived.archivedAt);
  assert.equal((await goalService.listGoals(alice.id)).items.length, 0);
  const archivedList = await goalService.listGoals(alice.id, { archived: true });
  assert.deepEqual(archivedList.items.map((g) => g.id), [goal.id]);
  const activeList = await goalService.listGoals(alice.id, { archived: false });
  assert.equal(activeList.items.length, 0);

  const unarchived = await goalService.updateGoal(alice.id, goal.id, { archived: false });
  assert.equal(unarchived.archivedAt, null);
  assert.deepEqual((await goalService.listGoals(alice.id)).items.map((g) => g.id), [goal.id]);

  // Detail includes milestones, habits with current schedule, tasks and progress.
  const m1 = await milestoneService.createMilestone(alice.id, goal.id, { title: "M1" });
  const m2 = await milestoneService.createMilestone(alice.id, goal.id, { title: "M2" });
  await milestoneService.updateMilestone(alice.id, m1.id, { completed: true });
  const habit = await habitService.createHabit(alice.id, {
    title: "Run",
    goalId: goal.id,
    months: MONTHS,
  });
  const t1 = await taskService.createTask(alice.id, goal.id, { title: "T1", milestoneId: m1.id });
  await taskService.createTask(alice.id, goal.id, { title: "T2", milestoneId: m2.id });
  await taskService.updateTask(alice.id, t1.id, { completed: true });

  const detail = await goalService.getGoal(alice.id, goal.id);
  assert.deepEqual(detail.milestones.map((m) => m.id), [m1.id, m2.id]);
  assert.equal(detail.habits.length, 1);
  assert.equal(detail.habits[0].id, habit.id);
  assert.equal(detail.habits[0].currentSchedule.unit, null);
  assert.deepEqual(detail.tasks.map((t) => t.title), ["T2", "T1"]);
  assert.deepEqual(detail.counts.milestones, 2);
  assert.equal(detail.counts.habits, 1);
  assert.equal(detail.counts.tasks, 2);
  assert.equal(detail.counts.schedules, 1);
  assert.deepEqual(detail.progress, {
    milestones: { total: 2, completed: 1 },
    habits: { total: 1, active: 1 },
    tasks: { total: 2, completed: 1 },
  });

  // Deleting a goal cascades through fake storage and is owner-only.
  await assert.rejects(goalService.deleteGoal(bob.id, goal.id), isCode(404, "not_found"));
  const removed = await goalService.deleteGoal(alice.id, goal.id);
  assert.equal(removed.message, "Goal deleted.");
  assert.equal(repo.goals.has(goal.id), false);
  assert.equal(repo.milestones.has(m1.id), false);
  assert.equal(repo.milestones.has(m2.id), false);
  assert.equal(repo.habits.has(habit.id), false);
  assert.equal(repo.tasks.size, 0);
  await assert.rejects(goalService.getGoal(alice.id, goal.id), isCode(404, "not_found"));
});

test("milestones: append positions, edit, completion toggles, atomic reorder and delete unlink", async () => {
  const { goalService, milestoneService, taskService, habitService, repo, alice, bob, setNow } = await setup();
  const goal = await goalService.createGoal(alice.id, { title: "Books", year: 2026 });
  const otherGoal = await goalService.createGoal(alice.id, { title: "Other", year: 2026 });

  const first = await milestoneService.createMilestone(alice.id, goal.id, {
    title: "  First  ",
    description: "  Read one  ",
    dueDate: "2026-03-31",
  });
  assert.equal(first.title, "First");
  assert.equal(first.description, "Read one");
  assert.equal(first.dueDate, "2026-03-31");
  assert.equal(first.position, 0);
  assert.equal(first.completedAt, null);

  const second = await milestoneService.createMilestone(alice.id, goal.id, { title: "Second" });
  assert.equal(second.position, 1);
  assert.equal(second.description, null);
  const later = await milestoneService.createMilestone(alice.id, goal.id, {
    title: "Later",
    position: 5,
  });
  assert.equal(later.position, 5);
  assert.deepEqual(
    (await milestoneService.listMilestones(alice.id, goal.id)).map((m) => m.title),
    ["First", "Second", "Later"],
  );
  await assert.rejects(milestoneService.createMilestone(alice.id, goal.id, { title: "" }), isFieldError("title"));
  await assert.rejects(
    milestoneService.createMilestone(alice.id, goal.id, { title: "Bad date", dueDate: "2026-02-30" }),
    isFieldError("dueDate"),
  );
  await assert.rejects(
    milestoneService.createMilestone(alice.id, goal.id, { title: "Bad pos", position: -1 }),
    isFieldError("position"),
  );

  // Completion toggle sets once, preserves on repeat and clears.
  const completed = await milestoneService.updateMilestone(alice.id, first.id, {
    completed: true,
    title: "First edited",
  });
  assert.equal(completed.title, "First edited");
  assert.ok(completed.completedAt);
  setNow(new Date("2026-12-22T12:00:00.000Z"));
  const stillCompleted = await milestoneService.updateMilestone(alice.id, first.id, { completed: true });
  assert.equal(stillCompleted.completedAt, completed.completedAt);
  const reopened = await milestoneService.updateMilestone(alice.id, first.id, { completed: false });
  assert.equal(reopened.completedAt, null);
  const cleared = await milestoneService.updateMilestone(alice.id, first.id, {
    description: null,
    dueDate: null,
  });
  assert.equal(cleared.description, null);
  assert.equal(cleared.dueDate, null);
  await assert.rejects(milestoneService.updateMilestone(alice.id, first.id, {}), isFieldError("request"));
  await assert.rejects(
    milestoneService.updateMilestone(alice.id, first.id, { dueDate: "nope" }),
    isFieldError("dueDate"),
  );

  // Atomic reorder requires the complete list exactly once.
  const reordered = await milestoneService.reorderMilestones(alice.id, goal.id, {
    milestoneIds: [later.id, first.id, second.id],
  });
  assert.deepEqual(reordered.map((m) => m.title), ["Later", "First edited", "Second"]);
  assert.deepEqual(reordered.map((m) => m.position), [0, 1, 2]);
  await assert.rejects(
    milestoneService.reorderMilestones(alice.id, goal.id, { milestoneIds: [later.id, first.id] }),
    isFieldError("milestoneIds"),
  );
  await assert.rejects(
    milestoneService.reorderMilestones(alice.id, goal.id, {
      milestoneIds: [later.id, first.id, second.id, second.id],
    }),
    isFieldError("milestoneIds"),
  );
  const otherMilestone = await milestoneService.createMilestone(alice.id, otherGoal.id, { title: "Other m" });
  await assert.rejects(
    milestoneService.reorderMilestones(alice.id, goal.id, {
      milestoneIds: [later.id, first.id, otherMilestone.id],
    }),
    isFieldError("milestoneIds"),
  );
  await assert.rejects(
    milestoneService.reorderMilestones(alice.id, goal.id, { milestoneIds: "nope" }),
    isFieldError("milestoneIds"),
  );
  await assert.rejects(
    milestoneService.reorderMilestones(alice.id, goal.id, { milestoneIds: [0, 1, 2] }),
    isFieldError("milestoneIds"),
  );

  // Deleting a milestone unlinks habits and tasks but keeps them under the goal.
  const habit = await habitService.createHabit(alice.id, {
    title: "Attached habit",
    goalId: goal.id,
    milestoneId: first.id,
    months: MONTHS,
  });
  const task = await taskService.createTask(alice.id, goal.id, { title: "Attached task", milestoneId: first.id });
  assert.equal(habit.milestoneId, first.id);
  assert.equal(task.milestoneId, first.id);

  await assert.rejects(milestoneService.deleteMilestone(bob.id, first.id), isCode(404, "not_found"));
  const removed = await milestoneService.deleteMilestone(alice.id, first.id);
  assert.equal(removed.message, "Milestone deleted.");
  assert.equal(repo.milestones.has(first.id), false);
  assert.equal(repo.habits.get(habit.id).milestoneId, null);
  assert.equal(repo.tasks.get(task.id).milestoneId, null);
  assert.equal(repo.habits.get(habit.id).goalId, goal.id);
  assert.equal(repo.tasks.get(task.id).goalId, goal.id);
  await assert.rejects(milestoneService.getMilestone(alice.id, first.id), isCode(404, "not_found"));

  // Ownership on every milestone endpoint.
  await assert.rejects(milestoneService.listMilestones(bob.id, goal.id), isCode(404, "not_found"));
  await assert.rejects(milestoneService.createMilestone(bob.id, goal.id, { title: "X" }), isCode(404, "not_found"));
  await assert.rejects(milestoneService.getMilestone(bob.id, second.id), isCode(404, "not_found"));
  await assert.rejects(
    milestoneService.updateMilestone(bob.id, second.id, { title: "X" }),
    isCode(404, "not_found"),
  );
  await assert.rejects(milestoneService.deleteMilestone(bob.id, second.id), isCode(404, "not_found"));
  await assert.rejects(milestoneService.reorderMilestones(bob.id, goal.id, { milestoneIds: [] }), isCode(404, "not_found"));
});

test("tasks: same-goal milestone validation, update/complete/delete and ownership", async () => {
  const { goalService, milestoneService, taskService, alice, bob, setNow } = await setup();
  const goal = await goalService.createGoal(alice.id, { title: "Home", year: 2026 });
  const otherGoal = await goalService.createGoal(alice.id, { title: "Work", year: 2026 });
  const ownMilestone = await milestoneService.createMilestone(alice.id, goal.id, { title: "Rooms" });
  const otherMilestone = await milestoneService.createMilestone(alice.id, otherGoal.id, { title: "Reports" });
  const bobGoal = await goalService.createGoal(bob.id, { title: "Bob", year: 2026 });
  const bobMilestone = await milestoneService.createMilestone(bob.id, bobGoal.id, { title: "Bob m" });

  const task = await taskService.createTask(alice.id, goal.id, {
    title: "  Paint kitchen  ",
    dueDate: "2026-12-24",
    milestoneId: ownMilestone.id,
  });
  assert.equal(task.title, "Paint kitchen");
  assert.equal(task.goalId, goal.id);
  assert.equal(task.milestoneId, ownMilestone.id);
  assert.equal(task.dueDate, "2026-12-24");
  assert.equal(task.completedAt, null);
  assert.equal(task.createdAt instanceof Date, true);

  await assert.rejects(
    taskService.createTask(alice.id, goal.id, { title: "Cross goal", milestoneId: otherMilestone.id }),
    isFieldError("milestoneId"),
  );
  await assert.rejects(
    taskService.createTask(alice.id, goal.id, { title: "Bob milestone", milestoneId: bobMilestone.id }),
    isFieldError("milestoneId"),
  );
  await assert.rejects(
    taskService.createTask(alice.id, goal.id, { title: "Bad milestone", milestoneId: 0 }),
    isFieldError("milestoneId"),
  );
  await assert.rejects(taskService.createTask(alice.id, goal.id, { title: "" }), isFieldError("title"));
  await assert.rejects(
    taskService.createTask(alice.id, goal.id, { title: "Bad due", dueDate: "2026-13-01" }),
    isFieldError("dueDate"),
  );
  await assert.rejects(taskService.createTask(alice.id, bobGoal.id, { title: "Not mine" }), isCode(404, "not_found"));
  await assert.rejects(taskService.createTask(bob.id, goal.id, { title: "Not mine" }), isCode(404, "not_found"));

  const edited = await taskService.updateTask(alice.id, task.id, { title: "Paint kitchen twice" });
  assert.equal(edited.title, "Paint kitchen twice");
  assert.equal(edited.milestoneId, ownMilestone.id);
  await assert.rejects(taskService.updateTask(alice.id, task.id, {}), isFieldError("request"));
  await assert.rejects(
    taskService.updateTask(alice.id, task.id, { milestoneId: otherMilestone.id }),
    isFieldError("milestoneId"),
  );
  await assert.rejects(
    taskService.updateTask(alice.id, task.id, { title: "   " }),
    isFieldError("title"),
  );

  const unlinked = await taskService.updateTask(alice.id, task.id, { milestoneId: null, dueDate: null });
  assert.equal(unlinked.milestoneId, null);
  assert.equal(unlinked.dueDate, null);
  const relinked = await taskService.updateTask(alice.id, task.id, { milestoneId: ownMilestone.id });
  assert.equal(relinked.milestoneId, ownMilestone.id);

  const completed = await taskService.updateTask(alice.id, task.id, { completed: true });
  assert.ok(completed.completedAt);
  setNow(new Date("2026-12-22T12:00:00.000Z"));
  const stillCompleted = await taskService.updateTask(alice.id, task.id, { completed: true });
  assert.equal(stillCompleted.completedAt, completed.completedAt);
  const reopened = await taskService.updateTask(alice.id, task.id, { completed: false });
  assert.equal(reopened.completedAt, null);

  await assert.rejects(taskService.getTask(bob.id, task.id), isCode(404, "not_found"));
  await assert.rejects(taskService.updateTask(bob.id, task.id, { title: "Mine" }), isCode(404, "not_found"));
  await assert.rejects(taskService.deleteTask(bob.id, task.id), isCode(404, "not_found"));
  const removed = await taskService.deleteTask(alice.id, task.id);
  assert.equal(removed.message, "Task deleted.");
  await assert.rejects(taskService.getTask(alice.id, task.id), isCode(404, "not_found"));
});

test("tasks: ordering, due-state filters, timezone day boundary and pagination", async () => {
  const { goalService, milestoneService, taskService, alice, setNow } = await setup();
  const goal = await goalService.createGoal(alice.id, { title: "Home", year: 2026 });
  const milestone = await milestoneService.createMilestone(alice.id, goal.id, { title: "Phase 1" });

  const mk = async (title, data = {}) => taskService.createTask(alice.id, goal.id, { title, ...data });
  const t1 = await mk("due 25", { dueDate: "2026-12-25" });
  const t2 = await mk("no date");
  const t3 = await mk("overdue 20", { dueDate: "2026-12-20", milestoneId: milestone.id });
  const t4 = await mk("done 19", { dueDate: "2026-12-19" });
  const t5 = await mk("due 25 later", { dueDate: "2026-12-25" });
  const t6 = await mk("done 19 later", { dueDate: "2026-12-19" });
  const todayTask = await mk("today", { dueDate: "2026-12-21" });
  const upcoming = await mk("upcoming", { dueDate: "2026-12-26", milestoneId: milestone.id });

  await taskService.updateTask(alice.id, t4.id, { completed: true });
  await taskService.updateTask(alice.id, t6.id, { completed: true });

  // Open before completed; due ascending with null last; then creation order.
  const all = await taskService.listTasks(alice.id, goal.id, { limit: 100 });
  assert.equal(all.nextCursor, null);
  assert.deepEqual(
    all.items.map((t) => t.id),
    [t3.id, todayTask.id, t1.id, t5.id, upcoming.id, t2.id, t4.id, t6.id],
  );

  const open = await taskService.listTasks(alice.id, goal.id, { status: "open", limit: 100 });
  assert.deepEqual(open.items.map((t) => t.id), [t3.id, todayTask.id, t1.id, t5.id, upcoming.id, t2.id]);
  const completed = await taskService.listTasks(alice.id, goal.id, { status: "completed", limit: 100 });
  assert.deepEqual(completed.items.map((t) => t.id), [t4.id, t6.id]);

  const overdue = await taskService.listTasks(alice.id, goal.id, { due: "overdue", limit: 100 });
  assert.deepEqual(overdue.items.map((t) => t.id), [t3.id, t4.id, t6.id]);
  const dueToday = await taskService.listTasks(alice.id, goal.id, { due: "due_today", limit: 100 });
  assert.deepEqual(dueToday.items.map((t) => t.id), [todayTask.id]);
  const dueTodayAlias = await taskService.listTasks(alice.id, goal.id, { due: "today", limit: 100 });
  assert.deepEqual(dueTodayAlias.items.map((t) => t.id), [todayTask.id]);
  const upcomingList = await taskService.listTasks(alice.id, goal.id, { due: "upcoming", limit: 100 });
  assert.deepEqual(upcomingList.items.map((t) => t.id), [t1.id, t5.id, upcoming.id]);
  const noDate = await taskService.listTasks(alice.id, goal.id, { due: "none", limit: 100 });
  assert.deepEqual(noDate.items.map((t) => t.id), [t2.id]);
  const combo = await taskService.listTasks(alice.id, goal.id, {
    status: "open",
    due: "overdue",
    milestoneId: milestone.id,
  });
  assert.deepEqual(combo.items.map((t) => t.id), [t3.id]);
  const byMilestone = await taskService.listTasks(alice.id, goal.id, {
    milestoneId: milestone.id,
    limit: 100,
  });
  assert.deepEqual(byMilestone.items.map((t) => t.id), [t3.id, upcoming.id]);

  // Pagination returns stable pages and cursor.
  const p1 = await taskService.listTasks(alice.id, goal.id, { limit: 3 });
  assert.deepEqual(p1.items.map((t) => t.id), [t3.id, todayTask.id, t1.id]);
  assert.ok(p1.nextCursor);
  const p2 = await taskService.listTasks(alice.id, goal.id, { limit: 3, cursor: p1.nextCursor });
  assert.deepEqual(p2.items.map((t) => t.id), [t5.id, upcoming.id, t2.id]);
  assert.ok(p2.nextCursor);
  const p3 = await taskService.listTasks(alice.id, goal.id, { limit: 3, cursor: p2.nextCursor });
  assert.deepEqual(p3.items.map((t) => t.id), [t4.id, t6.id]);
  assert.equal(p3.nextCursor, null);
  await assert.rejects(taskService.listTasks(alice.id, goal.id, { limit: 200 }), isFieldError("limit"));
  await assert.rejects(taskService.listTasks(alice.id, goal.id, { cursor: "bad" }), isFieldError("cursor"));
  await assert.rejects(
    taskService.listTasks(alice.id, goal.id, { status: "closed" }),
    isFieldError("status"),
  );
  await assert.rejects(taskService.listTasks(alice.id, goal.id, { due: "soon" }), isFieldError("due"));
  await assert.rejects(taskService.listTasks(alice.id, goal.id, { milestoneId: 0 }), isFieldError("milestoneId"));

  // Due states follow the user's diary day (03:00 local), not UTC midnight.
  // 01:30 UTC on Dec 22 is 02:30 in Africa/Douala, still diary day Dec 21.
  setNow(new Date("2026-12-22T01:30:00.000Z"));
  const stillToday = await taskService.listTasks(alice.id, goal.id, { due: "due_today", limit: 100 });
  assert.deepEqual(stillToday.items.map((t) => t.id), [todayTask.id]);
  const stillOverdue = await taskService.listTasks(alice.id, goal.id, { due: "overdue", limit: 100 });
  assert.deepEqual(stillOverdue.items.map((t) => t.id), [t3.id, t4.id, t6.id]);

  // At 03:00 local (02:00 UTC) the diary day rolls to Dec 22.
  setNow(new Date("2026-12-22T02:00:00.000Z"));
  const nextToday = await taskService.listTasks(alice.id, goal.id, { due: "due_today", limit: 100 });
  assert.deepEqual(nextToday.items.map((t) => t.id), []);
  const nextOverdue = await taskService.listTasks(alice.id, goal.id, { due: "overdue", limit: 100 });
  assert.deepEqual(
    nextOverdue.items.map((t) => t.id),
    [t3.id, todayTask.id, t4.id, t6.id],
  );
});

import test from "node:test";
import assert from "node:assert/strict";
import { getHabitProgress, getHabitCalendar } from "../src/lib/habit-progress.js";

const d = (day) => new Date(`${day}T00:00:00.000Z`);
const schedule = (effectiveFrom, values = {}) => ({
  effectiveFrom: d(effectiveFrom),
  timesPerWeek: 7,
  skipsPerMonth: 2,
  paused: false,
  ...values,
});
const checkIn = (habitId, day, status) => ({
  habitId,
  day: d(day),
  status,
  amount: null,
  createdAt: new Date("2026-12-01T00:00:00.000Z"),
  updatedAt: new Date("2026-12-01T00:00:00.000Z"),
});
const habitOf = (schedules, extra = {}) => ({
  id: 1,
  schedules,
  archivedAt: null,
  goal: { archivedAt: null },
  ...extra,
});

test("daily progress counts done, skipped, missed and pending, and pauses are neutral for streaks", () => {
  const habit = habitOf([
    schedule("2026-12-14", { paused: false }),
    schedule("2026-12-19", { paused: true }),
    schedule("2026-12-20", { paused: false }),
  ]);
  const checkIns = [
    checkIn(1, "2026-12-14", "done"),
    checkIn(1, "2026-12-15", "skipped"),
    checkIn(1, "2026-12-16", "done"),
    checkIn(1, "2026-12-18", "done"),
    checkIn(1, "2026-12-19", "done"), // optional on a paused day: not expected
    checkIn(1, "2026-12-20", "done"),
  ];

  const progress = getHabitProgress({
    habit,
    checkIns,
    today: "2026-12-21",
    month: "2026-12",
    timezone: "Africa/Douala",
  });

  assert.equal(progress.asOf, "2026-12-21");
  assert.deepEqual(progress.streak, {
    current: 2, // 20th done, 19th paused, 18th done; 17th missed resets
    mode: "daily",
    timesPerWeek: 7,
    unit: "days",
  });
  assert.deepEqual(progress.month, {
    month: "2026-12",
    expected: 7, // 14-18, 20, 21 (19 paused)
    done: 4, // 14, 16, 18, 20 (19 optional ignored)
    skipped: 1,
    missed: 1, // 17
    pending: 1, // 21
    covered: 5,
  });
  assert.deepEqual(progress.total, {
    since: "2026-12-14",
    expected: 7,
    done: 4,
    skipped: 1,
    missed: 1,
    pending: 1,
    covered: 5,
  });
});

test("today remains pending and does not reset a streak; an earlier missed day does", () => {
  const habit = habitOf([schedule("2026-12-18")]);
  const checkIns = [
    checkIn(1, "2026-12-18", "done"),
    checkIn(1, "2026-12-19", "skipped"),
    checkIn(1, "2026-12-20", "done"),
  ];

  const pendingToday = getHabitProgress({
    habit,
    checkIns,
    today: "2026-12-21",
    timezone: "Africa/Douala",
  });
  assert.equal(pendingToday.streak.current, 3); // 20,19,18
  assert.equal(pendingToday.month.pending, 1);
  assert.equal(pendingToday.month.missed, 0);

  const afterRollover = getHabitProgress({
    habit,
    checkIns,
    today: "2026-12-22",
    timezone: "Africa/Douala",
  });
  assert.equal(afterRollover.streak.current, 0); // 21st is now a missed day
  assert.equal(afterRollover.month.missed, 1);
  assert.equal(afterRollover.month.pending, 1); // 22nd
});

test("archive boundary excludes archived diary days from expectations without erasing earlier history", () => {
  const habit = habitOf([schedule("2026-12-14")], {
    archivedAt: new Date("2026-12-19T12:00:00.000Z"), // diary day 2026-12-19 in Douala
  });
  const checkIns = [
    checkIn(1, "2026-12-14", "done"),
    checkIn(1, "2026-12-15", "done"),
    checkIn(1, "2026-12-16", "done"),
    checkIn(1, "2026-12-19", "done"), // archived day: ignored
  ];

  const progress = getHabitProgress({
    habit,
    checkIns,
    today: "2026-12-21",
    timezone: "Africa/Douala",
  });
  assert.deepEqual(progress.month, {
    month: "2026-12",
    expected: 5, // 14-18 (19 onward archived)
    done: 3,
    skipped: 0,
    missed: 2, // 17,18
    pending: 0,
    covered: 3,
  });
  assert.equal(progress.streak.current, 0); // 18th missed before archive resets

  const calendar = getHabitCalendar({
    habit,
    checkIns,
    today: "2026-12-21",
    timezone: "Africa/Douala",
  });
  const byDay = Object.fromEntries(calendar.days.map((day) => [day.day, day]));
  assert.equal(byDay["2026-12-18"].state, "missed");
  assert.equal(byDay["2026-12-19"].state, "archived");
  assert.equal(byDay["2026-12-19"].checkIn.status, "done");
  assert.equal(byDay["2026-12-19"].expected, false);
});

test("weekly target evaluates ISO weeks with skipped days removed and keeps incomplete unsatisfied week neutral", () => {
  const habit = habitOf([schedule("2026-12-14", { timesPerWeek: 3 })]);
  const checkIns = [
    // Week 1 (Dec 14-20): 3 done, plus one skipped (removed from expectations).
    checkIn(1, "2026-12-14", "done"),
    checkIn(1, "2026-12-15", "skipped"),
    checkIn(1, "2026-12-16", "done"),
    checkIn(1, "2026-12-18", "done"),
    // Week 2 (Dec 21-27): only 2 done when checked on Wednesday -> not yet satisfied.
    checkIn(1, "2026-12-21", "done"),
    checkIn(1, "2026-12-22", "done"),
  ];

  const midWeek = getHabitProgress({
    habit,
    checkIns,
    today: "2026-12-23",
    timezone: "Africa/Douala",
  });
  assert.deepEqual(midWeek.streak, {
    current: 1,
    mode: "weekly",
    timesPerWeek: 3,
    unit: "weeks",
  });
  assert.equal(midWeek.month.done, 5);
  assert.equal(midWeek.month.skipped, 1);

  const withThirdDone = getHabitProgress({
    habit,
    checkIns: [...checkIns, checkIn(1, "2026-12-23", "done")],
    today: "2026-12-23",
    timezone: "Africa/Douala",
  });
  assert.equal(withThirdDone.streak.current, 2); // current week satisfied early

  // Week 2 is now a completed week (checked on Monday Dec 28) and missed its target.
  const afterWeek = getHabitProgress({
    habit,
    checkIns,
    today: "2026-12-28",
    timezone: "Africa/Douala",
  });
  assert.equal(afterWeek.streak.current, 0);
});

test("weekly target does not treat an in-progress week as satisfied before N done", () => {
  const habit = habitOf([schedule("2026-12-14", { timesPerWeek: 3 })]);
  const checkIns = [
    // Prior completed week missed its target (only 2 done of 3).
    checkIn(1, "2026-12-14", "done"),
    checkIn(1, "2026-12-15", "done"),
    // Current week Mon+Tue done of 3, with Wed-Sun still expected.
    checkIn(1, "2026-12-21", "done"),
    checkIn(1, "2026-12-22", "done"),
  ];

  const progress = getHabitProgress({
    habit,
    checkIns,
    today: "2026-12-23",
    timezone: "Africa/Douala",
  });
  assert.equal(progress.streak.current, 0);

  const satisfied = getHabitProgress({
    habit,
    checkIns: [...checkIns, checkIn(1, "2026-12-23", "done")],
    today: "2026-12-23",
    timezone: "Africa/Douala",
  });
  assert.equal(satisfied.streak.current, 1);
});

test("weekly target with fewer than N expected days requires all remaining expected days", () => {
  const habit = habitOf([schedule("2026-12-19", { timesPerWeek: 3 })]); // Sat, then Sun
  const bothDone = getHabitProgress({
    habit,
    checkIns: [
      checkIn(1, "2026-12-19", "done"),
      checkIn(1, "2026-12-20", "done"),
    ],
    today: "2026-12-20",
    timezone: "Africa/Douala",
  });
  assert.equal(bothDone.streak.current, 1);

  const oneDone = getHabitProgress({
    habit,
    checkIns: [checkIn(1, "2026-12-19", "done")],
    today: "2026-12-20",
    timezone: "Africa/Douala",
  });
  assert.equal(oneDone.streak.current, 0);
});

test("weekly all-paused/skipped week is neutral and pause days are removed from expectations", () => {
  const habit = habitOf([
    schedule("2026-12-14", { timesPerWeek: 3 }),
    schedule("2026-12-21", { timesPerWeek: 3, paused: true }),
    schedule("2026-12-28", { timesPerWeek: 3 }),
  ]);
  const progress = getHabitProgress({
    habit,
    checkIns: [
      checkIn(1, "2026-12-14", "done"),
      checkIn(1, "2026-12-15", "done"),
      checkIn(1, "2026-12-16", "done"),
    ],
    today: "2026-12-29",
    timezone: "Africa/Douala",
  });
  // Week Dec 21-27 is paused (neutral); current week Dec 28-29 has no done days yet.
  assert.equal(progress.streak.current, 1);
});

test("calendar exposes every day state, schedule pauses and optional check-ins", () => {
  const habit = habitOf([
    schedule("2026-12-17"),
    schedule("2026-12-19", { paused: true }),
    schedule("2026-12-20"),
  ]);
  const checkIns = [
    checkIn(1, "2026-12-17", "done"),
    checkIn(1, "2026-12-18", "skipped"),
    checkIn(1, "2026-12-19", "done"), // optional on paused day
  ];

  const calendar = getHabitCalendar({
    habit,
    checkIns,
    today: "2026-12-21",
    month: "2026-12",
    timezone: "Africa/Douala",
  });
  assert.equal(calendar.month, "2026-12");
  assert.equal(calendar.asOf, "2026-12-21");
  assert.equal(calendar.days.length, 31);
  const byDay = Object.fromEntries(calendar.days.map((day) => [day.day, day]));

  assert.equal(byDay["2026-12-16"].state, "before_start");
  assert.equal(byDay["2026-12-17"].state, "done");
  assert.equal(byDay["2026-12-18"].state, "skipped");
  assert.equal(byDay["2026-12-19"].state, "paused");
  assert.equal(byDay["2026-12-19"].expected, false);
  assert.equal(byDay["2026-12-19"].checkIn.status, "done");
  assert.equal(byDay["2026-12-20"].state, "missed");
  assert.equal(byDay["2026-12-21"].state, "pending");
  assert.equal(byDay["2026-12-22"].state, "future");
  assert.equal(byDay["2026-12-22"].expected, false);
  assert.equal(byDay["2026-12-23"].state, "future");
  assert.equal(byDay["2026-12-23"].expected, false);
});

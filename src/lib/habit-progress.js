import { appDay } from "./diary-day.js";
import {
  addDays,
  dateOnlyToDate,
  lastDayOfMonth,
  monthStartOf,
  toDateOnly,
} from "./date-only.js";

function sortSchedules(schedules) {
  return [...(schedules || [])].sort((a, b) => {
    const aFrom = toDateOnly(a.effectiveFrom);
    const bFrom = toDateOnly(b.effectiveFrom);
    return aFrom < bFrom ? -1 : aFrom > bFrom ? 1 : 0;
  });
}

function scheduleForDay(schedules, day) {
  let applicable = null;
  for (const schedule of schedules) {
    if (toDateOnly(schedule.effectiveFrom) <= day) applicable = schedule;
    else break;
  }
  return applicable;
}

function archiveBoundary(habit, timezone) {
  const days = [];
  if (habit.archivedAt) days.push(appDay(new Date(habit.archivedAt), timezone));
  if (habit.goal?.archivedAt) days.push(appDay(new Date(habit.goal.archivedAt), timezone));
  if (days.length === 0) return null;
  days.sort();
  return days[0];
}

function createContext({ habit, checkIns = [], today, timezone = "Africa/Douala" }) {
  const schedules = sortSchedules(habit.schedules);
  const start = schedules.length > 0 ? toDateOnly(schedules[0].effectiveFrom) : null;
  const archivedFrom = archiveBoundary(habit, timezone);
  const checkInsByDay = new Map();
  for (const checkIn of checkIns) {
    checkInsByDay.set(toDateOnly(checkIn.day), checkIn);
  }

  const todaySchedule = scheduleForDay(schedules, today) || schedules[0] || null;
  const mode = todaySchedule && todaySchedule.timesPerWeek < 7 ? "weekly" : "daily";

  return {
    schedules,
    start,
    archivedFrom,
    checkInsByDay,
    today,
    mode,
    timesPerWeek: todaySchedule?.timesPerWeek ?? 7,
  };
}

function resolveDay(context, day) {
  const schedule = context.start && day >= context.start ? scheduleForDay(context.schedules, day) : null;
  const beforeStart = schedule === null;
  const future = day > context.today;
  const archived = context.archivedFrom !== null && day >= context.archivedFrom;
  const paused = Boolean(schedule?.paused);
  const checkIn = context.checkInsByDay.get(day) || null;

  let state;
  if (beforeStart) state = "before_start";
  else if (future) state = "future";
  else if (archived) state = "archived";
  else if (paused) state = "paused";
  else if (checkIn?.status === "done") state = "done";
  else if (checkIn?.status === "skipped") state = "skipped";
  else if (day === context.today) state = "pending";
  else state = "missed";

  const expected = !beforeStart && !future && !archived && !paused;
  let status = null;
  if (expected) {
    if (checkIn?.status === "done") status = "done";
    else if (checkIn?.status === "skipped") status = "skipped";
    else if (day < context.today) status = "missed";
    else status = "pending";
  }

  return { day, state, expected, paused, archived, status, schedule, checkIn };
}

function recordsBetween(context, from, to) {
  const records = [];
  if (!context.start || from > to) return records;
  const start = from < context.start ? context.start : from;
  for (let day = start; day <= to; day = addDays(day, 1)) {
    records.push(resolveDay(context, day));
  }
  return records;
}

function summarize(records) {
  const counts = { expected: 0, done: 0, skipped: 0, missed: 0, pending: 0, covered: 0 };
  for (const record of records) {
    if (!record.expected) continue;
    counts.expected += 1;
    if (record.status === "done") counts.done += 1;
    else if (record.status === "skipped") counts.skipped += 1;
    else if (record.status === "missed") counts.missed += 1;
    else if (record.status === "pending") counts.pending += 1;
  }
  counts.covered = counts.done + counts.skipped;
  return counts;
}

function dailyStreak(records) {
  let current = 0;
  for (let i = records.length - 1; i >= 0; i -= 1) {
    const record = records[i];
    if (!record.expected) continue; // paused, archived or before start: neutral
    if (record.status === "pending") continue; // today is not over yet
    if (record.status === "done" || record.status === "skipped") {
      current += 1;
      continue;
    }
    break; // missed expected day resets the streak
  }
  return current;
}

function isoWeekStart(day) {
  const weekday = dateOnlyToDate(day).getUTCDay(); // 0=Sun..6=Sat
  const daysSinceMonday = (weekday + 6) % 7;
  return addDays(day, -daysSinceMonday);
}

function weeklyStreak(context, records) {
  const weeks = new Map();
  for (const record of records) {
    const weekStart = isoWeekStart(record.day);
    if (!weeks.has(weekStart)) {
      weeks.set(weekStart, {
        weekStart,
        weekEnd: addDays(weekStart, 6),
        records: [],
      });
    }
    weeks.get(weekStart).records.push(record);
  }

  const evaluated = [];
  for (const week of weeks.values()) {
    const complete = week.weekEnd < context.today;
    const scheduleDay = complete ? week.weekEnd : context.today;
    const targetSchedule = scheduleForDay(context.schedules, scheduleDay);
    const target = targetSchedule?.timesPerWeek ?? context.timesPerWeek;

    // Evaluate expectations across the whole ISO week, including later days of
    // an in-progress week. Skipped, paused, before-start and archived days are
    // removed from that week's expectations.
    let expectedDays = 0;
    let doneDays = 0;
    const firstDay = context.start && week.weekStart < context.start ? context.start : week.weekStart;
    for (let day = firstDay; day <= week.weekEnd; day = addDays(day, 1)) {
      if (context.archivedFrom !== null && day >= context.archivedFrom) continue;
      const schedule = scheduleForDay(context.schedules, day);
      if (!schedule || schedule.paused) continue;
      const checkIn = context.checkInsByDay.get(day) || null;
      if (checkIn?.status === "skipped") continue;
      expectedDays += 1;
      if (checkIn?.status === "done") doneDays += 1;
    }

    const satisfied = expectedDays > 0 && doneDays >= Math.min(target, expectedDays);
    const neutral = expectedDays === 0 || (!complete && !satisfied);
    evaluated.push({ complete, satisfied, neutral });
  }

  let current = 0;
  for (let i = evaluated.length - 1; i >= 0; i -= 1) {
    const week = evaluated[i];
    if (week.neutral) continue;
    if (week.satisfied) {
      current += 1;
      continue;
    }
    if (week.complete) break; // an unsatisfied completed week resets it
  }
  return current;
}

export function getHabitProgress({ habit, checkIns = [], today, month, timezone = "Africa/Douala" }) {
  const context = createContext({ habit, checkIns, today, timezone });
  const targetMonth = month || today.slice(0, 7);
  const monthStart = monthStartOf(`${targetMonth}-01`);
  const monthEnd = lastDayOfMonth(monthStart);
  const records = recordsBetween(context, context.start, today);
  const monthRecords = records.filter((record) => record.day >= monthStart && record.day <= monthEnd);

  const currentStreak = context.mode === "weekly"
    ? weeklyStreak(context, records)
    : dailyStreak(records);

  return {
    asOf: today,
    streak: {
      current: currentStreak,
      mode: context.mode,
      timesPerWeek: context.timesPerWeek,
      unit: context.mode === "weekly" ? "weeks" : "days",
    },
    month: {
      month: targetMonth,
      ...summarize(monthRecords),
    },
    total: {
      since: context.start,
      ...summarize(records),
    },
  };
}

export function getHabitCalendar({ habit, checkIns = [], today, month, timezone = "Africa/Douala" }) {
  const context = createContext({ habit, checkIns, today, timezone });
  const targetMonth = month || today.slice(0, 7);
  const monthStart = monthStartOf(`${targetMonth}-01`);
  const monthEnd = lastDayOfMonth(monthStart);

  const days = [];
  for (let day = monthStart; day <= monthEnd; day = addDays(day, 1)) {
    const record = resolveDay(context, day);
    days.push({
      day: record.day,
      state: record.state,
      expected: record.expected,
      paused: record.paused,
      checkIn: record.checkIn,
    });
  }

  return { asOf: today, month: targetMonth, days };
}

// Raw day records for an arbitrary date range, used by analytics/insights.
// Days before a habit starts (or after `today`) are omitted; neutral days such
// as paused/archived days are included with `expected: false` so callers can
// distinguish them from missing days.
export function getHabitRecords({
  habit,
  checkIns = [],
  today,
  from,
  to = today,
  timezone = "Africa/Douala",
}) {
  const context = createContext({ habit, checkIns, today, timezone });
  if (!context.start) return [];
  const safeFrom = from && from > context.start ? from : context.start;
  const safeTo = to < today ? to : today;
  if (safeFrom > safeTo) return [];
  return recordsBetween(context, safeFrom, safeTo);
}

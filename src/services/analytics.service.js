import { AppError } from "../lib/app-error.js";
import { appDay } from "../lib/diary-day.js";
import {
  addDays,
  addMonths,
  dateOnlyToDate,
  lastDayOfMonth,
  monthStartOf,
  toDateOnly,
} from "../lib/date-only.js";
import { getHabitProgress, getHabitRecords } from "../lib/habit-progress.js";
import { notFound } from "../lib/input-rules.js";

const RANGE_KEYS = new Set(["30d", "90d", "12m"]);

function completionRate({ done, missed, skipped }) {
  const resolved = done + missed + skipped;
  if (resolved <= 0) return 0;
  return Math.round((done / resolved) * 1000) / 10;
}

function emptyCounts() {
  return { expected: 0, done: 0, skipped: 0, missed: 0, pending: 0 };
}

function addRecord(target, record) {
  if (!record.expected) return;
  target.expected += 1;
  if (record.status === "done") target.done += 1;
  else if (record.status === "skipped") target.skipped += 1;
  else if (record.status === "missed") target.missed += 1;
  else if (record.status === "pending") target.pending += 1;
}

function withRate(counts) {
  return { ...counts, completionRate: completionRate(counts) };
}

function isoWeekStart(day) {
  const weekday = dateOnlyToDate(day).getUTCDay();
  return addDays(day, -((weekday + 6) % 7));
}

function rangeBounds(rangeKey, today) {
  if (rangeKey === "90d") return { from: addDays(today, -89), bucket: "week" };
  if (rangeKey === "12m") return { from: addMonths(monthStartOf(today), -11), bucket: "month" };
  return { from: addDays(today, -29), bucket: "day" };
}

function bucketKey(bucket, day) {
  if (bucket === "week") return isoWeekStart(day);
  if (bucket === "month") return `${day.slice(0, 7)}-01`;
  return day;
}

function buildTrend(days, bucket) {
  const buckets = new Map();
  const rangeStart = days[0].day;
  const rangeEnd = days[days.length - 1].day;
  for (const day of days) {
    const key = bucketKey(bucket, day.day);
    if (!buckets.has(key)) {
      const start = key < rangeStart ? rangeStart : key;
      const bucketEnd = bucket === "week"
        ? addDays(key, 6)
        : bucket === "month"
          ? lastDayOfMonth(key)
          : key;
      const end = bucketEnd > rangeEnd ? rangeEnd : bucketEnd;
      buckets.set(key, { start, end, counts: emptyCounts() });
    }
    const counts = buckets.get(key).counts;
    counts.expected += day.expected;
    counts.done += day.done;
    counts.skipped += day.skipped;
    counts.missed += day.missed;
    counts.pending += day.pending;
  }

  return [...buckets.values()].map((entry) => ({
    start: entry.start,
    end: entry.end,
    ...withRate(entry.counts),
  }));
}

function summarizeGoal(goal, today, timezone, from) {
  const milestoneTotal = goal.milestones.length;
  const milestoneCompleted = goal.milestones.filter((m) => m.completedAt).length;
  const taskTotal = goal.tasks.length;
  const taskCompleted = goal.tasks.filter((t) => t.completedAt).length;
  const taskOverdue = goal.tasks.filter((t) =>
    !t.completedAt && t.dueDate && toDateOnly(t.dueDate) < today,
  ).length;

  const counts = emptyCounts();
  let activeHabits = 0;
  for (const habit of goal.habits) {
    const archived = Boolean(habit.archivedAt || goal.archivedAt);
    if (!archived) activeHabits += 1;
    const records = getHabitRecords({
      habit: { ...habit, goal: { archivedAt: goal.archivedAt } },
      checkIns: habit.checkIns || [],
      today,
      from,
      to: today,
      timezone,
    });
    for (const record of records) addRecord(counts, record);
  }

  return {
    id: goal.id,
    year: goal.year,
    title: goal.title,
    archived: Boolean(goal.archivedAt),
    milestones: { total: milestoneTotal, completed: milestoneCompleted },
    tasks: { total: taskTotal, completed: taskCompleted, overdue: taskOverdue },
    habits: { total: goal.habits.length, active: activeHabits },
    planned: counts.expected,
    actual: counts.done,
    skipped: counts.skipped,
    missed: counts.missed,
    pending: counts.pending,
    completionRate: completionRate(counts),
  };
}

export class AnalyticsService {
  constructor(analyticsRepo, authRepo, { now = () => new Date() } = {}) {
    this.analyticsRepo = analyticsRepo;
    this.authRepo = authRepo;
    this.now = now;
  }

  async getInsights(userId, rangeKey = "30d") {
    if (!RANGE_KEYS.has(rangeKey)) {
      throw new AppError({
        statusCode: 422,
        code: "validation_error",
        message: "The request contains invalid data.",
        details: { fieldErrors: { range: ["range must be one of: 30d, 90d, 12m."] } },
      });
    }

    const user = await this.authRepo.findUserById(userId);
    if (!user) throw notFound("User not found.");

    const now = this.now();
    const today = appDay(now, user.timezone);
    const { from, bucket } = rangeBounds(rangeKey, today);
    const { goals, journalEntries } = await this.analyticsRepo.findInsightsData(userId, {
      fromDay: from,
      toDay: today,
    });

    const overallByDay = new Map();
    const dailySummary = [];

    for (let day = from; day <= today; day = addDays(day, 1)) {
      const dayKey = day;
      const counts = emptyCounts();
      overallByDay.set(dayKey, counts);
      dailySummary.push(dayKey);
    }

    const habits = [];
    const goalSummaries = [];

    for (const goal of goals) {
      if (!goal.isDefault) {
        goalSummaries.push(summarizeGoal(goal, today, user.timezone, from));
      }
      for (const habit of goal.habits) {
        const archived = Boolean(habit.archivedAt || goal.archivedAt);
        const records = getHabitRecords({
          habit,
          checkIns: habit.checkIns || [],
          today,
          from,
          to: today,
          timezone: user.timezone,
        });

        const habitCounts = emptyCounts();
        for (const record of records) {
          addRecord(habitCounts, record);
          const dayCounts = overallByDay.get(record.day);
          if (dayCounts) addRecord(dayCounts, record);
        }

        const progress = getHabitProgress({
          habit,
          checkIns: habit.checkIns || [],
          today,
          month: today.slice(0, 7),
          timezone: user.timezone,
        });
        const currentSchedule = [...(habit.schedules || [])]
          .sort((a, b) => toDateOnly(b.effectiveFrom).localeCompare(toDateOnly(a.effectiveFrom)))[0] || null;

        const entry = {
          id: habit.id,
          title: habit.title,
          goalId: goal.id,
          goalTitle: goal.title,
          archived,
          unit: currentSchedule?.unit ?? null,
          targetAmount: currentSchedule?.targetAmount === null || currentSchedule?.targetAmount === undefined
            ? null
            : Number(currentSchedule.targetAmount),
          timesPerWeek: currentSchedule?.timesPerWeek ?? 7,
          paused: Boolean(currentSchedule?.paused),
          streak: progress.streak,
          totals: withRate(habitCounts),
        };
        habits.push(entry);
      }
    }

    const days = dailySummary.map((day) => {
      const counts = overallByDay.get(day) || emptyCounts();
      return { day, ...withRate(counts) };
    });

    const summaryCounts = emptyCounts();
    for (const day of days) {
      summaryCounts.expected += day.expected;
      summaryCounts.done += day.done;
      summaryCounts.skipped += day.skipped;
      summaryCounts.missed += day.missed;
      summaryCounts.pending += day.pending;
    }

    const weekStart = isoWeekStart(today);
    const weekDays = days.filter((day) => day.day >= weekStart);
    const weekCounts = emptyCounts();
    for (const day of weekDays) {
      weekCounts.expected += day.expected;
      weekCounts.done += day.done;
      weekCounts.skipped += day.skipped;
      weekCounts.missed += day.missed;
      weekCounts.pending += day.pending;
    }
    const weekJournalEntries = journalEntries.filter((entry) => {
      const day = toDateOnly(entry.day);
      return day >= weekStart && day <= today;
    }).length;

    const activeHabits = habits.filter((habit) => !habit.archived);

    return {
      asOf: today,
      timezone: user.timezone,
      range: {
        key: rangeKey,
        from,
        to: today,
        bucket,
      },
      summary: {
        activeHabits: activeHabits.length,
        trackedHabits: habits.length,
        journalEntries: journalEntries.length,
        ...withRate(summaryCounts),
      },
      trend: buildTrend(days, bucket),
      heatmap: days,
      habits,
      streaks: activeHabits
        .map((habit) => ({
          habitId: habit.id,
          title: habit.title,
          goalTitle: habit.goalTitle,
          current: habit.streak.current,
          unit: habit.streak.unit,
          mode: habit.streak.mode,
          timesPerWeek: habit.streak.timesPerWeek,
        }))
        .sort((a, b) => b.current - a.current),
      goals: goalSummaries,
      week: {
        start: weekStart,
        end: addDays(weekStart, 6),
        journalEntries: weekJournalEntries,
        ...withRate(weekCounts),
      },
    };
  }
}

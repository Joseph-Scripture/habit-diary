import { zipSync, strToU8 } from "fflate";
import { AppError } from "../lib/app-error.js";
import { notFound } from "../lib/input-rules.js";
import { toDateOnly } from "../lib/date-only.js";

const EXPORT_VERSION = 1;

function iso(value) {
  if (!value) return null;
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

function numberOrNull(value) {
  if (value === null || value === undefined) return null;
  return Number(value);
}

function minutesToTime(minutes) {
  const safe = Number.isInteger(minutes) ? Math.min(Math.max(minutes, 0), 1439) : 0;
  return `${String(Math.floor(safe / 60)).padStart(2, "0")}:${String(safe % 60).padStart(2, "0")}`;
}

function csvEscape(value) {
  if (value === null || value === undefined) return "";
  const text = typeof value === "boolean" ? (value ? "true" : "false") : String(value);
  if (/[",\r\n]/.test(text)) return `"${text.replaceAll('"', '""')}"`;
  return text;
}

export function toCsv(columns, rows) {
  const lines = [columns.join(",")];
  for (const row of rows) {
    lines.push(columns.map((column) => csvEscape(row[column])).join(","));
  }
  return `${lines.join("\r\n")}\r\n`;
}

function normalizeExport({ user, goals, journalEntries, notificationPreferences }) {
  return {
    formatVersion: EXPORT_VERSION,
    user: {
      id: user.id,
      email: user.email,
      name: user.name ?? null,
      timezone: user.timezone,
      locale: user.locale,
      createdAt: iso(user.createdAt),
      updatedAt: iso(user.updatedAt),
    },
    goals: goals.map((goal) => ({
      id: goal.id,
      year: goal.year,
      title: goal.title,
      description: goal.description ?? null,
      isDefault: Boolean(goal.isDefault),
      archivedAt: iso(goal.archivedAt),
      createdAt: iso(goal.createdAt),
      updatedAt: iso(goal.updatedAt),
      milestones: (goal.milestones || []).map((milestone) => ({
        id: milestone.id,
        goalId: milestone.goalId,
        title: milestone.title,
        description: milestone.description ?? null,
        dueDate: toDateOnly(milestone.dueDate),
        position: milestone.position,
        completedAt: iso(milestone.completedAt),
        createdAt: iso(milestone.createdAt),
        updatedAt: iso(milestone.updatedAt),
      })),
      tasks: (goal.tasks || []).map((task) => ({
        id: task.id,
        goalId: task.goalId,
        milestoneId: task.milestoneId ?? null,
        title: task.title,
        dueDate: toDateOnly(task.dueDate),
        completedAt: iso(task.completedAt),
        createdAt: iso(task.createdAt),
        updatedAt: iso(task.updatedAt),
      })),
      habits: (goal.habits || []).map((habit) => ({
        id: habit.id,
        goalId: habit.goalId,
        milestoneId: habit.milestoneId ?? null,
        title: habit.title,
        archivedAt: iso(habit.archivedAt),
        createdAt: iso(habit.createdAt),
        updatedAt: iso(habit.updatedAt),
        schedules: (habit.schedules || []).map((schedule) => ({
          habitId: schedule.habitId,
          effectiveFrom: toDateOnly(schedule.effectiveFrom),
          timesPerWeek: schedule.timesPerWeek,
          unit: schedule.unit ?? null,
          targetAmount: numberOrNull(schedule.targetAmount),
          skipsPerMonth: schedule.skipsPerMonth,
          paused: Boolean(schedule.paused),
          createdAt: iso(schedule.createdAt),
        })),
        months: (habit.months || []).map((month) => ({
          id: month.id,
          habitId: month.habitId,
          month: toDateOnly(month.month),
          description: month.description,
          completedAt: iso(month.completedAt),
          createdAt: iso(month.createdAt),
          updatedAt: iso(month.updatedAt),
        })),
        checkIns: (habit.checkIns || []).map((checkIn) => ({
          habitId: checkIn.habitId,
          day: toDateOnly(checkIn.day),
          status: checkIn.status,
          amount: numberOrNull(checkIn.amount),
          createdAt: iso(checkIn.createdAt),
          updatedAt: iso(checkIn.updatedAt),
        })),
      })),
    })),
    journalEntries: journalEntries.map((entry) => ({
      day: toDateOnly(entry.day),
      body: entry.body,
      createdAt: iso(entry.createdAt),
      updatedAt: iso(entry.updatedAt),
    })),
    notificationPreferences: notificationPreferences
      ? {
          dailyReminderEnabled: Boolean(notificationPreferences.dailyReminderEnabled),
          dailyReminderTime: minutesToTime(notificationPreferences.dailyReminderMinutes),
          weeklyReviewEnabled: Boolean(notificationPreferences.weeklyReviewEnabled),
          weeklyReviewDay: notificationPreferences.weeklyReviewDay,
          weeklyReviewTime: minutesToTime(notificationPreferences.weeklyReviewMinutes),
          updatedAt: iso(notificationPreferences.updatedAt),
        }
      : null,
  };
}

function buildCsvFiles(data) {
  const milestones = [];
  const tasks = [];
  const habits = [];
  const schedules = [];
  const months = [];
  const checkIns = [];

  for (const goal of data.goals) {
    milestones.push(...goal.milestones);
    tasks.push(...goal.tasks);
    for (const habit of goal.habits) {
      const { schedules: habitSchedules, months: habitMonths, checkIns: habitCheckIns, ...habitRow } = habit;
      habits.push(habitRow);
      schedules.push(...habitSchedules);
      months.push(...habitMonths);
      checkIns.push(...habitCheckIns);
    }
  }

  return {
    "profile.csv": toCsv(
      ["id", "email", "name", "timezone", "locale", "created_at", "updated_at"],
      [{
        id: data.user.id,
        email: data.user.email,
        name: data.user.name,
        timezone: data.user.timezone,
        locale: data.user.locale,
        created_at: data.user.createdAt,
        updated_at: data.user.updatedAt,
      }],
    ),
    "goals.csv": toCsv(
      ["id", "year", "title", "description", "is_default", "archived_at", "created_at", "updated_at"],
      data.goals.map((goal) => ({
        id: goal.id,
        year: goal.year,
        title: goal.title,
        description: goal.description,
        is_default: goal.isDefault,
        archived_at: goal.archivedAt,
        created_at: goal.createdAt,
        updated_at: goal.updatedAt,
      })),
    ),
    "milestones.csv": toCsv(
      ["id", "goal_id", "title", "description", "due_date", "position", "completed_at", "created_at", "updated_at"],
      milestones.map((m) => ({
        id: m.id,
        goal_id: m.goalId,
        title: m.title,
        description: m.description,
        due_date: m.dueDate,
        position: m.position,
        completed_at: m.completedAt,
        created_at: m.createdAt,
        updated_at: m.updatedAt,
      })),
    ),
    "tasks.csv": toCsv(
      ["id", "goal_id", "milestone_id", "title", "due_date", "completed_at", "created_at", "updated_at"],
      tasks.map((t) => ({
        id: t.id,
        goal_id: t.goalId,
        milestone_id: t.milestoneId,
        title: t.title,
        due_date: t.dueDate,
        completed_at: t.completedAt,
        created_at: t.createdAt,
        updated_at: t.updatedAt,
      })),
    ),
    "habits.csv": toCsv(
      ["id", "goal_id", "milestone_id", "title", "archived_at", "created_at", "updated_at"],
      habits.map((h) => ({
        id: h.id,
        goal_id: h.goalId,
        milestone_id: h.milestoneId,
        title: h.title,
        archived_at: h.archivedAt,
        created_at: h.createdAt,
        updated_at: h.updatedAt,
      })),
    ),
    "habit_schedules.csv": toCsv(
      ["habit_id", "effective_from", "times_per_week", "unit", "target_amount", "skips_per_month", "paused", "created_at"],
      schedules.map((s) => ({
        habit_id: s.habitId,
        effective_from: s.effectiveFrom,
        times_per_week: s.timesPerWeek,
        unit: s.unit,
        target_amount: s.targetAmount,
        skips_per_month: s.skipsPerMonth,
        paused: s.paused,
        created_at: s.createdAt,
      })),
    ),
    "habit_months.csv": toCsv(
      ["id", "habit_id", "month", "description", "completed_at", "created_at", "updated_at"],
      months.map((m) => ({
        id: m.id,
        habit_id: m.habitId,
        month: m.month,
        description: m.description,
        completed_at: m.completedAt,
        created_at: m.createdAt,
        updated_at: m.updatedAt,
      })),
    ),
    "check_ins.csv": toCsv(
      ["habit_id", "day", "status", "amount", "created_at", "updated_at"],
      checkIns.map((c) => ({
        habit_id: c.habitId,
        day: c.day,
        status: c.status,
        amount: c.amount,
        created_at: c.createdAt,
        updated_at: c.updatedAt,
      })),
    ),
    "journal_entries.csv": toCsv(
      ["day", "body", "created_at", "updated_at"],
      data.journalEntries,
    ),
    "notification_preferences.csv": toCsv(
      ["daily_reminder_enabled", "daily_reminder_time", "weekly_review_enabled", "weekly_review_day", "weekly_review_time", "updated_at"],
      data.notificationPreferences
        ? [{
            daily_reminder_enabled: data.notificationPreferences.dailyReminderEnabled,
            daily_reminder_time: data.notificationPreferences.dailyReminderTime,
            weekly_review_enabled: data.notificationPreferences.weeklyReviewEnabled,
            weekly_review_day: data.notificationPreferences.weeklyReviewDay,
            weekly_review_time: data.notificationPreferences.weeklyReviewTime,
            updated_at: data.notificationPreferences.updatedAt,
          }]
        : [],
    ),
  };
}

export class ExportService {
  constructor(exportRepo, authRepo, { now = () => new Date() } = {}) {
    this.exportRepo = exportRepo;
    this.authRepo = authRepo;
    this.now = now;
  }

  async exportData(userId, format = "json") {
    if (format !== "json" && format !== "csv") {
      throw new AppError({
        statusCode: 422,
        code: "validation_error",
        message: "The request contains invalid data.",
        details: { fieldErrors: { format: ["format must be one of: json, csv."] } },
      });
    }

    const user = await this.authRepo.findUserById(userId);
    if (!user) throw notFound("User not found.");
    const content = await this.exportRepo.findUserContent(userId);
    const data = normalizeExport({ user, ...content });
    const day = this.now().toISOString().slice(0, 10);

    if (format === "csv") {
      const files = buildCsvFiles(data);
      const entries = {};
      for (const [name, csv] of Object.entries(files)) entries[name] = strToU8(csv);
      return {
        filename: `habit-diary-export-${day}.zip`,
        contentType: "application/zip",
        body: Buffer.from(zipSync(entries)),
      };
    }

    return {
      filename: `habit-diary-export-${day}.json`,
      contentType: "application/json; charset=utf-8",
      body: `${JSON.stringify(data, null, 2)}\n`,
    };
  }
}

import { AppError } from "../lib/app-error.js";
import { appDay } from "../lib/diary-day.js";
import {
  isValidDateOnly,
  dateOnlyToDate,
  toDateOnly,
  monthStartOf,
  lastDayOfMonth,
  addMonths,
  daysBetween,
} from "../lib/date-only.js";
import { getHabitProgress, getHabitCalendar } from "../lib/habit-progress.js";

const MAX_MONTHS = 12;
const MAX_DESCRIPTION_LENGTH = 2000;
const MAX_TARGET_AMOUNT = 9999999999.99;
const MAX_CHECKIN_RANGE_DAYS = 366;

const fieldError = (field, message) =>
  new AppError({
    statusCode: 422,
    code: "validation_error",
    message: "The request contains invalid data.",
    details: { fieldErrors: { [field]: [message] } },
  });

const codeError = (statusCode, code, message, details) =>
  new AppError({ statusCode, code, message, ...(details ? { details } : {}) });

const notFound = (message) =>
  new AppError({ statusCode: 404, code: "not_found", message });

const hasOwn = (object, key) =>
  object !== null && typeof object === "object" && Object.prototype.hasOwnProperty.call(object, key);

function normalizeTitle(value) {
  if (typeof value !== "string") throw fieldError("title", "Title must be a string.");
  const title = value.trim();
  if (title.length < 1 || title.length > 200) {
    throw fieldError("title", "Title must be between 1 and 200 characters.");
  }
  return title;
}

function normalizeDescription(value, field = "description") {
  if (typeof value !== "string") throw fieldError(field, "Description must be a string.");
  const description = value.trim();
  if (description.length < 1 || description.length > MAX_DESCRIPTION_LENGTH) {
    throw fieldError(field, `Description must be between 1 and ${MAX_DESCRIPTION_LENGTH} characters.`);
  }
  return description;
}

function normalizeMonths(months) {
  if (!Array.isArray(months) || months.length < 1 || months.length > MAX_MONTHS) {
    throw fieldError("months", `Months must contain between 1 and ${MAX_MONTHS} entries.`);
  }

  return months.map((entry, index) => {
    const field = `months[${index}].description`;
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      throw fieldError(field, "Description must be a string.");
    }
    return normalizeDescription(entry.description, field);
  });
}

function normalizeTargetAmount(value) {
  if (value === undefined || value === null) return null;
  if (typeof value !== "number" && typeof value !== "string") {
    throw fieldError("schedule.targetAmount", "Target amount must be a number.");
  }
  const text = String(value).trim();
  const amount = Number(text);
  if (!Number.isFinite(amount) || amount <= 0) {
    throw fieldError("schedule.targetAmount", "Target amount must be greater than 0.");
  }
  if (!/^\d+(\.\d{1,2})?$/.test(text)) {
    throw fieldError("schedule.targetAmount", "Target amount must have at most 2 decimal places.");
  }
  if (amount > MAX_TARGET_AMOUNT) {
    throw fieldError("schedule.targetAmount", "Target amount is too large.");
  }
  return amount;
}

function normalizeUnit(value) {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") throw fieldError("schedule.unit", "Unit must be a string.");
  const unit = value.trim();
  if (unit === "") return null;
  if (unit.length > 40) {
    throw fieldError("schedule.unit", "Unit must be at most 40 characters.");
  }
  return unit;
}

function normalizeTimesPerWeek(value) {
  if (!Number.isInteger(value) || value < 1 || value > 7) {
    throw fieldError("schedule.timesPerWeek", "timesPerWeek must be an integer between 1 and 7.");
  }
  return value;
}

function normalizeSkipsPerMonth(value) {
  if (!Number.isInteger(value) || value < 0 || value > 31) {
    throw fieldError("schedule.skipsPerMonth", "skipsPerMonth must be an integer between 0 and 31.");
  }
  return value;
}

function normalizePaused(value) {
  if (typeof value !== "boolean") {
    throw fieldError("schedule.paused", "paused must be a boolean.");
  }
  return value;
}

function normalizeScheduleValues(input, base, { lockedUnit } = {}) {
  const schedule = input || {};

  const timesPerWeek = schedule.timesPerWeek === undefined
    ? (base?.timesPerWeek ?? 7)
    : normalizeTimesPerWeek(schedule.timesPerWeek);
  const skipsPerMonth = schedule.skipsPerMonth === undefined
    ? (base?.skipsPerMonth ?? 2)
    : normalizeSkipsPerMonth(schedule.skipsPerMonth);
  const paused = schedule.paused === undefined
    ? (base?.paused ?? false)
    : normalizePaused(schedule.paused);

  const hasUnit = hasOwn(schedule, "unit") && schedule.unit !== undefined;
  const unit = hasUnit ? normalizeUnit(schedule.unit) : (base?.unit ?? null);

  if (lockedUnit !== undefined && hasUnit && unit !== lockedUnit) {
    throw codeError(422, "unit_immutable", "A habit's unit cannot change across schedule versions.");
  }

  const hasTarget = hasOwn(schedule, "targetAmount") && schedule.targetAmount !== undefined;
  const targetAmount = hasTarget
    ? normalizeTargetAmount(schedule.targetAmount)
    : (base?.targetAmount === undefined ? null : (base.targetAmount === null ? null : Number(base.targetAmount)));

  if (unit === null && targetAmount !== null) {
    throw fieldError("schedule.unit", "Unit is required when targetAmount is provided.");
  }
  if (unit !== null && targetAmount === null) {
    throw fieldError("schedule.targetAmount", "Target amount is required when unit is provided.");
  }

  return { timesPerWeek, unit, targetAmount, skipsPerMonth, paused };
}

function normalizeSchedule(input, today) {
  if (input !== undefined && (input === null || typeof input !== "object" || Array.isArray(input))) {
    throw fieldError("schedule", "Schedule must be an object.");
  }
  const schedule = input || {};

  const effectiveFrom = schedule.effectiveFrom === undefined
    ? today
    : schedule.effectiveFrom;

  if (!isValidDateOnly(effectiveFrom)) {
    throw fieldError("schedule.effectiveFrom", "effectiveFrom must be a valid date in YYYY-MM-DD format.");
  }
  if (effectiveFrom > today) {
    throw fieldError("schedule.effectiveFrom", "effectiveFrom cannot be in the future.");
  }

  const defaults = { timesPerWeek: 7, unit: null, targetAmount: null, skipsPerMonth: 2, paused: false };
  return {
    effectiveFrom: dateOnlyToDate(effectiveFrom),
    ...normalizeScheduleValues(schedule, defaults),
  };
}

function normalizeCheckInAmount(value) {
  if (typeof value !== "number" && typeof value !== "string") {
    throw codeError(422, "invalid_amount", "Amount must be a number.", {
      fieldErrors: { amount: ["Amount must be a number."] },
    });
  }
  const text = String(value).trim();
  const amount = Number(text);
  if (!Number.isFinite(amount) || amount <= 0) {
    throw codeError(422, "invalid_amount", "Amount must be greater than 0.", {
      fieldErrors: { amount: ["Amount must be greater than 0."] },
    });
  }
  if (!/^\d+(\.\d{1,2})?$/.test(text)) {
    throw codeError(422, "invalid_amount", "Amount must have at most 2 decimal places.", {
      fieldErrors: { amount: ["Amount must have at most 2 decimal places."] },
    });
  }
  if (amount > MAX_TARGET_AMOUNT) {
    throw codeError(422, "invalid_amount", "Amount is too large.", {
      fieldErrors: { amount: ["Amount is too large."] },
    });
  }
  return amount;
}

export function serializeSchedule(schedule) {
  return {
    effectiveFrom: toDateOnly(schedule.effectiveFrom),
    timesPerWeek: schedule.timesPerWeek,
    unit: schedule.unit,
    targetAmount: schedule.targetAmount === null || schedule.targetAmount === undefined
      ? null
      : Number(schedule.targetAmount),
    skipsPerMonth: schedule.skipsPerMonth,
    paused: schedule.paused,
    createdAt: schedule.createdAt,
  };
}

function serializeMonth(month) {
  return {
    id: month.id,
    month: toDateOnly(month.month),
    description: month.description,
    completedAt: month.completedAt ?? null,
    createdAt: month.createdAt,
    updatedAt: month.updatedAt,
  };
}

export function serializeCheckIn(checkIn) {
  if (!checkIn) return null;
  return {
    habitId: checkIn.habitId,
    day: toDateOnly(checkIn.day),
    status: checkIn.status,
    amount: checkIn.amount === null || checkIn.amount === undefined ? null : Number(checkIn.amount),
    createdAt: checkIn.createdAt,
    updatedAt: checkIn.updatedAt,
  };
}

export function serializeMilestone(milestone) {
  if (!milestone) return null;
  return {
    id: milestone.id,
    goalId: milestone.goalId ?? null,
    title: milestone.title,
    description: milestone.description ?? null,
    dueDate: toDateOnly(milestone.dueDate),
    position: milestone.position,
    completedAt: milestone.completedAt ?? null,
    createdAt: milestone.createdAt,
    updatedAt: milestone.updatedAt,
  };
}

export function serializeHabit(habit, { includeSchedules = false, day } = {}) {
  const schedules = sortSchedulesNewestFirst(habit.schedules);
  const currentSchedule = day
    ? schedules.find((schedule) => toDateOnly(schedule.effectiveFrom) <= day) || null
    : schedules[0] || null;
  const out = {
    id: habit.id,
    title: habit.title,
    goalId: habit.goalId,
    milestoneId: habit.milestoneId ?? null,
    archivedAt: habit.archivedAt ?? null,
    createdAt: habit.createdAt,
    updatedAt: habit.updatedAt,
    goal: habit.goal
      ? {
          id: habit.goal.id,
          title: habit.goal.title,
          description: habit.goal.description ?? null,
          year: habit.goal.year,
          isDefault: Boolean(habit.goal.isDefault),
          archivedAt: habit.goal.archivedAt ?? null,
        }
      : null,
    milestone: serializeMilestone(habit.milestone),
    currentSchedule: currentSchedule ? serializeSchedule(currentSchedule) : null,
    months: Array.isArray(habit.months) ? habit.months.map(serializeMonth) : [],
  };

  if (includeSchedules) {
    out.schedules = schedules.map(serializeSchedule);
  }

  return out;
}

function sortSchedulesNewestFirst(schedules) {
  return [...(schedules || [])].sort((a, b) => {
    const ad = toDateOnly(a.effectiveFrom);
    const bd = toDateOnly(b.effectiveFrom);
    return ad < bd ? 1 : ad > bd ? -1 : 0;
  });
}

function pickScheduleForDay(schedules, day) {
  return sortSchedulesNewestFirst(schedules)
    .find((schedule) => toDateOnly(schedule.effectiveFrom) <= day) || null;
}

function normalizeHabitMonth(month, today) {
  const value = month === undefined || month === null || month === "" ? today.slice(0, 7) : month;
  if (typeof value !== "string" || !/^\d{4}-\d{2}$/.test(value) || !isValidDateOnly(`${value}-01`)) {
    throw fieldError("month", "month must be a valid calendar month in YYYY-MM format.");
  }
  return value;
}

export class HabitService {
  constructor(habitRepo, authRepo, { now = () => new Date() } = {}) {
    this.habitRepo = habitRepo;
    this.authRepo = authRepo;
    this.now = now;
  }

  async _getOwnedHabit(userId, habitId) {
    const habit = await this.habitRepo.findHabitForUser(userId, habitId);
    if (!habit) throw notFound("Habit not found.");
    return habit;
  }

  async _currentUserAndDay(userId) {
    const user = await this.authRepo.findUserById(userId);
    if (!user) throw notFound("User not found.");
    return { user, today: appDay(this.now(), user.timezone) };
  }

  async _currentDay(userId) {
    return (await this._currentUserAndDay(userId)).today;
  }

  async listHabits(userId, { includeArchived = false } = {}) {
    const today = await this._currentDay(userId);
    const habits = await this.habitRepo.listHabitsForUser(userId, { includeArchived });
    return habits.map((habit) => serializeHabit(habit, { day: today }));
  }

  async getHabit(userId, habitId) {
    const habit = await this._getOwnedHabit(userId, habitId);
    const today = await this._currentDay(userId);
    return serializeHabit(habit, { includeSchedules: true, day: today });
  }

  async createHabit(userId, input = {}) {
    const today = await this._currentDay(userId);
    const year = Number(today.slice(0, 4));

    if (typeof input.title !== "string") throw fieldError("title", "Title must be a string.");
    const title = normalizeTitle(input.title);

    let goalId = null;
    if (input.goalId !== undefined && input.goalId !== null) {
      if (!Number.isInteger(input.goalId) || input.goalId < 1) {
        throw fieldError("goalId", "goalId must be a positive integer.");
      }
      const goal = await this.habitRepo.findGoalForUser(userId, input.goalId);
      if (!goal) throw notFound("Goal not found.");
      if (goal.archivedAt) {
        throw fieldError("goalId", "Archived goals cannot receive new habits.");
      }
      goalId = goal.id;
    }

    let milestoneId = null;
    if (input.milestoneId !== undefined && input.milestoneId !== null) {
      if (!Number.isInteger(input.milestoneId) || input.milestoneId < 1) {
        throw fieldError("milestoneId", "milestoneId must be a positive integer.");
      }
      if (goalId === null) {
        throw fieldError("milestoneId", "milestoneId requires goalId.");
      }
      const milestone = await this.habitRepo.findMilestoneForUser(userId, goalId, input.milestoneId);
      if (!milestone) {
        throw fieldError("milestoneId", "Milestone does not belong to the selected goal.");
      }
      milestoneId = milestone.id;
    }

    const schedule = normalizeSchedule(input.schedule, today);
    const descriptions = normalizeMonths(input.months);
    const firstMonth = monthStartOf(today);
    const months = descriptions.map((description, index) => ({
      month: dateOnlyToDate(addMonths(firstMonth, index)),
      description,
    }));

    const habit = await this.habitRepo.createHabit({
      userId,
      year,
      goalId,
      defaultGoalTitle: `My ${year} habits`,
      milestoneId,
      title,
      schedule,
      months,
    });
    return serializeHabit(habit, { includeSchedules: true, day: today });
  }

  async updateHabit(userId, habitId, changes = {}) {
    const habit = await this._getOwnedHabit(userId, habitId);
    const data = {};

    if (changes.title !== undefined) data.title = normalizeTitle(changes.title);
    if (changes.archived !== undefined) {
      if (typeof changes.archived !== "boolean") {
        throw fieldError("archived", "archived must be a boolean.");
      }
      data.archivedAt = changes.archived ? (habit.archivedAt ?? this.now()) : null;
    }

    if (Object.keys(data).length === 0) {
      throw fieldError("request", "At least one of title or archived must be provided.");
    }

    const updated = await this.habitRepo.updateHabit(habit.id, data);
    const today = await this._currentDay(userId);
    return serializeHabit(updated, { includeSchedules: true, day: today });
  }

  async deleteHabit(userId, habitId) {
    const habit = await this._getOwnedHabit(userId, habitId);
    await this.habitRepo.deleteHabit(habit.id);
    return { message: "Habit deleted." };
  }

  async updateMonth(userId, habitId, monthId, changes = {}) {
    const habit = await this._getOwnedHabit(userId, habitId);
    const month = (habit.months || []).find((m) => m.id === monthId);
    if (!month) throw notFound("Monthly plan entry not found.");

    const data = {};
    if (changes.description !== undefined) {
      data.description = normalizeDescription(changes.description);
    }
    if (changes.completed !== undefined) {
      if (typeof changes.completed !== "boolean") {
        throw fieldError("completed", "completed must be a boolean.");
      }
      data.completedAt = changes.completed ? (month.completedAt ?? this.now()) : null;
    }

    if (Object.keys(data).length === 0) {
      throw fieldError("request", "At least one of description or completed must be provided.");
    }

    const updated = await this.habitRepo.updateHabitMonth(month.id, data);
    return serializeMonth(updated);
  }

  // ── Schedule versions ────────────────────────────────────────────────────

  async listSchedules(userId, habitId) {
    const habit = await this._getOwnedHabit(userId, habitId);
    return sortSchedulesNewestFirst(habit.schedules).map(serializeSchedule);
  }

  async getEffectiveSchedule(userId, habitId, dayInput) {
    const habit = await this._getOwnedHabit(userId, habitId);
    const today = await this._currentDay(userId);
    const day = dayInput === undefined || dayInput === "" ? today : dayInput;
    if (!isValidDateOnly(day)) {
      throw fieldError("day", "day must be a valid date in YYYY-MM-DD format.");
    }
    const schedule = pickScheduleForDay(habit.schedules, day);
    return { day, schedule: schedule ? serializeSchedule(schedule) : null };
  }

  async addScheduleVersion(userId, habitId, input = {}) {
    const habit = await this._getOwnedHabit(userId, habitId);
    const today = await this._currentDay(userId);

    if (habit.archivedAt) {
      throw codeError(409, "habit_archived", "Archived habits cannot be scheduled.");
    }
    if (habit.goal?.archivedAt) {
      throw codeError(409, "goal_archived", "Habits under archived goals cannot be scheduled.");
    }

    const effectiveFrom = input.effectiveFrom === undefined ? today : input.effectiveFrom;
    if (!isValidDateOnly(effectiveFrom)) {
      throw fieldError("effectiveFrom", "effectiveFrom must be a valid date in YYYY-MM-DD format.");
    }
    if (effectiveFrom < today) {
      throw codeError(422, "schedule_effective_in_past", "New schedule versions cannot start before the current diary day.");
    }

    const schedules = sortSchedulesNewestFirst(habit.schedules);
    if (schedules.some((s) => toDateOnly(s.effectiveFrom) === effectiveFrom)) {
      throw codeError(409, "schedule_exists", "A schedule version already exists for that effective date.");
    }
    if (schedules.length === 0) throw notFound("Habit schedule not found.");

    const base = schedules[0];
    const lockedUnit = schedules[schedules.length - 1].unit;
    const values = normalizeScheduleValues(input, base, { lockedUnit });
    const created = await this.habitRepo.createSchedule(habit.id, {
      effectiveFrom: dateOnlyToDate(effectiveFrom),
      ...values,
    });
    return serializeSchedule(created);
  }

  async updateTodaySchedule(userId, habitId, effectiveFrom, changes = {}) {
    const habit = await this._getOwnedHabit(userId, habitId);
    const today = await this._currentDay(userId);

    if (!isValidDateOnly(effectiveFrom)) {
      throw fieldError("effectiveFrom", "effectiveFrom must be a valid date in YYYY-MM-DD format.");
    }
    if (effectiveFrom < today) {
      throw codeError(422, "schedule_effective_in_past", "Past schedule versions are read-only.");
    }
    if (effectiveFrom > today) {
      throw codeError(422, "schedule_not_editable", "Only the schedule version effective today can be edited in place.");
    }

    const schedules = sortSchedulesNewestFirst(habit.schedules);
    const existing = schedules.find((s) => toDateOnly(s.effectiveFrom) === effectiveFrom);
    if (!existing) throw notFound("Schedule version not found.");

    const allowed = ["timesPerWeek", "unit", "targetAmount", "skipsPerMonth", "paused"];
    if (!allowed.some((key) => changes[key] !== undefined)) {
      throw fieldError("request", "At least one schedule field must be provided.");
    }

    const lockedUnit = schedules[schedules.length - 1].unit;
    const values = normalizeScheduleValues(changes, existing, { lockedUnit });
    const updated = await this.habitRepo.updateSchedule(habit.id, dateOnlyToDate(effectiveFrom), values);
    return serializeSchedule(updated);
  }

  // ── Check-ins ──────────────────────────────────────────────────────────────

  async listCheckIns(userId, habitId, { from, to } = {}) {
    const habit = await this._getOwnedHabit(userId, habitId);
    const today = await this._currentDay(userId);

    if (from !== undefined && from !== "" && !isValidDateOnly(from)) {
      throw fieldError("from", "from must be a valid date in YYYY-MM-DD format.");
    }
    if (to !== undefined && to !== "" && !isValidDateOnly(to)) {
      throw fieldError("to", "to must be a valid date in YYYY-MM-DD format.");
    }
    const hasFrom = from !== undefined && from !== "";
    const hasTo = to !== undefined && to !== "";
    const fromDay = hasFrom ? from : monthStartOf(hasTo ? to : today);
    const toDay = hasTo ? to : lastDayOfMonth(fromDay);

    if (fromDay > toDay) {
      throw fieldError("from", "from must not be after to.");
    }
    if (daysBetween(fromDay, toDay) > MAX_CHECKIN_RANGE_DAYS) {
      throw fieldError("to", `Date range must not exceed ${MAX_CHECKIN_RANGE_DAYS} days.`);
    }

    const rows = await this.habitRepo.listCheckInsForHabit(habit.id, {
      from: dateOnlyToDate(fromDay),
      to: dateOnlyToDate(toDay),
    });

    // Skip budget for the month of `from` (calendar/month views).
    const budgetMonth = monthStartOf(fromDay);
    const budgetMonthEnd = lastDayOfMonth(budgetMonth);
    const monthRows = fromDay === budgetMonth && toDay === budgetMonthEnd
      ? rows
      : await this.habitRepo.listCheckInsForHabit(habit.id, {
          from: dateOnlyToDate(budgetMonth),
          to: dateOnlyToDate(budgetMonthEnd),
        });
    const schedules = sortSchedulesNewestFirst(habit.schedules);
    const currentMonthStart = monthStartOf(today);
    const budgetDay = budgetMonth <= currentMonthStart
      ? (budgetMonthEnd < today ? budgetMonthEnd : today)
      : budgetMonth;
    const monthSchedule = pickScheduleForDay(schedules, budgetDay);
    const skipsUsed = monthRows.filter((row) => row.status === "skipped").length;
    const skipLimit = monthSchedule ? monthSchedule.skipsPerMonth : null;
    const skipBudget = {
      month: budgetMonth.slice(0, 7),
      limit: skipLimit,
      used: skipsUsed,
      remaining: skipLimit === null ? null : Math.max(skipLimit - skipsUsed, 0),
    };

    return { from: fromDay, to: toDay, checkIns: rows.map(serializeCheckIn), skipBudget };
  }

  async getCheckIn(userId, habitId, day) {
    const habit = await this._getOwnedHabit(userId, habitId);
    if (!isValidDateOnly(day)) {
      throw fieldError("day", "day must be a valid date in YYYY-MM-DD format.");
    }
    const checkIn = await this.habitRepo.findCheckIn(habit.id, dateOnlyToDate(day));
    if (!checkIn) throw notFound("Check-in not found.");
    return serializeCheckIn(checkIn);
  }

  async upsertCheckIn(userId, habitId, input = {}) {
    const habit = await this._getOwnedHabit(userId, habitId);
    const today = await this._currentDay(userId);

    const day = input.day === undefined ? today : input.day;
    if (!isValidDateOnly(day)) {
      throw fieldError("day", "day must be a valid date in YYYY-MM-DD format.");
    }
    if (input.status !== "done" && input.status !== "skipped") {
      throw fieldError("status", "status must be one of: done, skipped.");
    }

    const dayDate = dateOnlyToDate(day);
    const existing = await this.habitRepo.findCheckIn(habit.id, dayDate);
    if (!existing) {
      if (habit.archivedAt) {
        throw codeError(409, "habit_archived", "Archived habits cannot receive new check-ins.");
      }
      if (habit.goal?.archivedAt) {
        throw codeError(409, "goal_archived", "Habits under archived goals cannot receive new check-ins.");
      }
    }

    const schedules = sortSchedulesNewestFirst(habit.schedules);
    if (schedules.length === 0) throw notFound("Habit schedule not found.");
    const start = toDateOnly(schedules[schedules.length - 1].effectiveFrom);
    if (day < start) {
      throw codeError(422, "checkin_before_start", "Check-in day cannot be before the habit start date.");
    }
    if (day > today) {
      throw codeError(422, "checkin_in_future", "Check-in day cannot be in the future.");
    }

    const schedule = pickScheduleForDay(schedules, day);
    if (!schedule) {
      throw codeError(422, "checkin_before_start", "Check-in day cannot be before the habit start date.");
    }
    const measurable = schedule.targetAmount !== null && schedule.targetAmount !== undefined;
    const hasAmount = input.amount !== undefined && input.amount !== null;
    let amount = null;

    if (measurable) {
      if (input.status === "done") {
        if (!hasAmount) {
          throw codeError(422, "amount_required", "A positive amount is required for a done check-in on a measurable habit.");
        }
        amount = normalizeCheckInAmount(input.amount);
      } else if (hasAmount) {
        throw codeError(422, "amount_not_allowed", "Skipped check-ins must not include an amount.");
      }
    } else if (hasAmount) {
      throw codeError(422, "amount_not_allowed", "Yes/no habits must not include an amount.");
    }

    if (input.status === "skipped") {
      const monthStart = monthStartOf(day);
      const monthEnd = lastDayOfMonth(day);
      const monthRows = await this.habitRepo.listCheckInsForHabit(habit.id, {
        from: dateOnlyToDate(monthStart),
        to: dateOnlyToDate(monthEnd),
      });
      const otherSkips = monthRows.filter(
        (row) => row.status === "skipped" && toDateOnly(row.day) !== day,
      ).length;
      const projected = otherSkips + 1;
      const limit = schedule.skipsPerMonth;
      if (projected > limit) {
        throw codeError(409, "skip_budget_exhausted", "Skip budget exhausted for this month.", {
          limit,
          used: projected,
          remaining: 0,
          month: day.slice(0, 7),
        });
      }
    }

    const saved = await this.habitRepo.upsertCheckIn(habit.id, dayDate, {
      status: input.status,
      amount,
    });
    return serializeCheckIn(saved);
  }

  // ── Progress, streaks and calendar ───────────────────────────────────────

  async getProgress(userId, habitId, { month } = {}) {
    const habit = await this._getOwnedHabit(userId, habitId);
    const { user, today } = await this._currentUserAndDay(userId);
    const targetMonth = normalizeHabitMonth(month, today);
    const schedules = sortSchedulesNewestFirst(habit.schedules);
    if (schedules.length === 0) throw notFound("Habit schedule not found.");

    const start = toDateOnly(schedules[schedules.length - 1].effectiveFrom);
    const checkIns = start <= today
      ? await this.habitRepo.listCheckInsForHabit(habit.id, {
          from: dateOnlyToDate(start),
          to: dateOnlyToDate(today),
        })
      : [];

    return getHabitProgress({
      habit,
      checkIns,
      today,
      month: targetMonth,
      timezone: user.timezone,
    });
  }

  async getCalendar(userId, habitId, { month } = {}) {
    const habit = await this._getOwnedHabit(userId, habitId);
    const { user, today } = await this._currentUserAndDay(userId);
    const targetMonth = normalizeHabitMonth(month, today);
    const monthStart = `${targetMonth}-01`;
    const monthEnd = lastDayOfMonth(monthStart);
    const checkIns = await this.habitRepo.listCheckInsForHabit(habit.id, {
      from: dateOnlyToDate(monthStart),
      to: dateOnlyToDate(monthEnd),
    });

    const calendar = getHabitCalendar({
      habit,
      checkIns,
      today,
      month: targetMonth,
      timezone: user.timezone,
    });
    return {
      ...calendar,
      days: calendar.days.map((day) => ({
        ...day,
        checkIn: serializeCheckIn(day.checkIn),
      })),
    };
  }

  async deleteCheckIn(userId, habitId, day) {
    const habit = await this._getOwnedHabit(userId, habitId);
    if (!isValidDateOnly(day)) {
      throw fieldError("day", "day must be a valid date in YYYY-MM-DD format.");
    }
    const dayDate = dateOnlyToDate(day);
    const existing = await this.habitRepo.findCheckIn(habit.id, dayDate);
    if (!existing) throw notFound("Check-in not found.");
    await this.habitRepo.deleteCheckIn(habit.id, dayDate);
    return { message: "Check-in deleted." };
  }
}

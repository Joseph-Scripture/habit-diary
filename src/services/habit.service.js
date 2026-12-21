import { AppError } from "../lib/app-error.js";
import { appDay } from "../lib/diary-day.js";
import {
  isValidDateOnly,
  dateOnlyToDate,
  toDateOnly,
  monthStartOf,
  addMonths,
} from "../lib/date-only.js";

const MAX_MONTHS = 12;
const MAX_DESCRIPTION_LENGTH = 2000;
const MAX_TARGET_AMOUNT = 9999999999.99;

const fieldError = (field, message) =>
  new AppError({
    statusCode: 422,
    code: "validation_error",
    message: "The request contains invalid data.",
    details: { fieldErrors: { [field]: [message] } },
  });

const notFound = (message) =>
  new AppError({ statusCode: 404, code: "not_found", message });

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

  const timesPerWeek = schedule.timesPerWeek === undefined ? 7 : schedule.timesPerWeek;
  if (!Number.isInteger(timesPerWeek) || timesPerWeek < 1 || timesPerWeek > 7) {
    throw fieldError("schedule.timesPerWeek", "timesPerWeek must be an integer between 1 and 7.");
  }

  const skipsPerMonth = schedule.skipsPerMonth === undefined ? 2 : schedule.skipsPerMonth;
  if (!Number.isInteger(skipsPerMonth) || skipsPerMonth < 0 || skipsPerMonth > 31) {
    throw fieldError("schedule.skipsPerMonth", "skipsPerMonth must be an integer between 0 and 31.");
  }

  const paused = schedule.paused === undefined ? false : schedule.paused;
  if (typeof paused !== "boolean") {
    throw fieldError("schedule.paused", "paused must be a boolean.");
  }

  const unit = normalizeUnit(schedule.unit);
  const targetAmount = normalizeTargetAmount(schedule.targetAmount);
  if (unit === null && targetAmount !== null) {
    throw fieldError("schedule.unit", "Unit is required when targetAmount is provided.");
  }
  if (unit !== null && targetAmount === null) {
    throw fieldError("schedule.targetAmount", "Target amount is required when unit is provided.");
  }

  return {
    effectiveFrom: dateOnlyToDate(effectiveFrom),
    timesPerWeek,
    unit,
    targetAmount,
    skipsPerMonth,
    paused,
  };
}

function serializeSchedule(schedule) {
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

function serializeMilestone(milestone) {
  if (!milestone) return null;
  return {
    id: milestone.id,
    title: milestone.title,
    description: milestone.description ?? null,
    dueDate: toDateOnly(milestone.dueDate),
    position: milestone.position,
    completedAt: milestone.completedAt ?? null,
  };
}

function serializeHabit(habit, { includeSchedules = false } = {}) {
  const schedules = Array.isArray(habit.schedules) ? habit.schedules : [];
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
          archivedAt: habit.goal.archivedAt ?? null,
        }
      : null,
    milestone: serializeMilestone(habit.milestone),
    currentSchedule: schedules[0] ? serializeSchedule(schedules[0]) : null,
    months: Array.isArray(habit.months) ? habit.months.map(serializeMonth) : [],
  };

  if (includeSchedules) {
    out.schedules = schedules.map(serializeSchedule);
  }

  return out;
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

  async _currentDay(userId) {
    const user = await this.authRepo.findUserById(userId);
    if (!user) throw notFound("User not found.");
    return appDay(this.now(), user.timezone);
  }

  async listHabits(userId, { includeArchived = false } = {}) {
    const habits = await this.habitRepo.listHabitsForUser(userId, { includeArchived });
    return habits.map((habit) => serializeHabit(habit));
  }

  async getHabit(userId, habitId) {
    const habit = await this._getOwnedHabit(userId, habitId);
    return serializeHabit(habit, { includeSchedules: true });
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
    return serializeHabit(habit, { includeSchedules: true });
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
    return serializeHabit(updated, { includeSchedules: true });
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
}

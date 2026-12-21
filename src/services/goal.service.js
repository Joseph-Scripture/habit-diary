import { appDay } from "../lib/diary-day.js";
import { parsePagination, paginate } from "../lib/pagination.js";
import { serializeHabit, serializeMilestone } from "./habit.service.js";
import { serializeTask } from "./task.service.js";
import {
  fieldError,
  notFound,
  normalizeTitle,
  normalizeDescription,
  normalizeYear,
  normalizeBoolean,
} from "../lib/input-rules.js";

export function serializeGoal(goal, { detail = false, day } = {}) {
  const habits = Array.isArray(goal.habits) ? goal.habits : [];
  const milestones = Array.isArray(goal.milestones) ? goal.milestones : [];
  const tasks = Array.isArray(goal.tasks) ? goal.tasks : [];

  const counts = {
    milestones: goal._count?.milestones ?? (detail ? milestones.length : 0),
    habits: goal._count?.habits ?? (detail ? habits.length : 0),
    tasks: goal._count?.tasks ?? (detail ? tasks.length : 0),
    checkIns: goal.checkInCount ?? habits.reduce((sum, habit) => sum + (habit._count?.checkIns ?? 0), 0),
    schedules: goal.scheduleCount ?? habits.reduce((sum, habit) => sum + (habit._count?.schedules ?? 0), 0),
  };

  const out = {
    id: goal.id,
    year: goal.year,
    title: goal.title,
    description: goal.description ?? null,
    isDefault: Boolean(goal.isDefault),
    archivedAt: goal.archivedAt ?? null,
    createdAt: goal.createdAt,
    updatedAt: goal.updatedAt,
    counts,
  };

  if (detail) {
    out.milestones = milestones.map(serializeMilestone);
    out.habits = habits.map((habit) => serializeHabit(habit, { day }));
    out.tasks = tasks.map(serializeTask);
    out.progress = {
      milestones: {
        total: counts.milestones,
        completed: milestones.filter((milestone) => milestone.completedAt).length,
      },
      habits: {
        total: counts.habits,
        active: habits.filter((habit) => !habit.archivedAt).length,
      },
      tasks: {
        total: counts.tasks,
        completed: tasks.filter((task) => task.completedAt).length,
      },
    };
  }

  return out;
}

export class GoalService {
  constructor(goalRepo, authRepo, { now = () => new Date() } = {}) {
    this.goalRepo = goalRepo;
    this.authRepo = authRepo;
    this.now = now;
  }

  async _currentDay(userId) {
    const user = await this.authRepo.findUserById(userId);
    if (!user) throw notFound("User not found.");
    return appDay(this.now(), user.timezone);
  }

  async _getOwnedGoal(userId, goalId) {
    const goal = await this.goalRepo.findGoalForUser(userId, goalId);
    if (!goal) throw notFound("Goal not found.");
    return goal;
  }

  async createGoal(userId, input = {}) {
    const today = await this._currentDay(userId);
    const title = normalizeTitle(input.title, "title");
    const description = input.description === undefined
      ? null
      : normalizeDescription(input.description, "description");
    const year = input.year === undefined
      ? Number(today.slice(0, 4))
      : normalizeYear(input.year, "year");

    const goal = await this.goalRepo.createGoal({ userId, year, title, description });
    return serializeGoal(goal);
  }

  async listGoals(userId, { year, archived, limit, cursor } = {}) {
    let normalizedYear;
    if (year !== undefined && year !== "") {
      const parsed = Number(year);
      if (!Number.isInteger(parsed) || parsed < 2026 || parsed > 2100) {
        throw fieldError("year", "year must be an integer between 2026 and 2100.");
      }
      normalizedYear = parsed;
    }

    let archivedFilter = false;
    if (archived !== undefined && archived !== "") {
      if (archived === true || archived === "true") archivedFilter = true;
      else if (archived === false || archived === "false") archivedFilter = false;
      else throw fieldError("archived", "archived must be true or false.");
    }

    const { limit: perPage, offset } = parsePagination({ limit, cursor });
    const rows = await this.goalRepo.listGoalsForUser(userId, {
      year: normalizedYear,
      archived: archivedFilter,
      skip: offset,
      take: perPage + 1,
    });
    const page = paginate(rows, { limit: perPage, offset });
    return { items: page.items.map((goal) => serializeGoal(goal)), nextCursor: page.nextCursor };
  }

  async getGoal(userId, goalId) {
    const goal = await this.goalRepo.findGoalDetailForUser(userId, goalId);
    if (!goal) throw notFound("Goal not found.");
    const day = await this._currentDay(userId);
    return serializeGoal(goal, { detail: true, day });
  }

  async updateGoal(userId, goalId, changes = {}) {
    const goal = await this._getOwnedGoal(userId, goalId);
    const data = {};

    if (changes.title !== undefined) data.title = normalizeTitle(changes.title, "title");
    if (changes.description !== undefined) {
      data.description = normalizeDescription(changes.description, "description");
    }
    if (changes.year !== undefined) data.year = normalizeYear(changes.year, "year");
    if (changes.archived !== undefined) {
      const archived = normalizeBoolean(changes.archived, "archived");
      data.archivedAt = archived ? (goal.archivedAt ?? this.now()) : null;
    }

    if (Object.keys(data).length === 0) {
      throw fieldError(
        "request",
        "At least one of title, description, year or archived must be provided.",
      );
    }

    await this.goalRepo.updateGoal(goal.id, data);
    const detail = await this.goalRepo.findGoalDetailForUser(userId, goal.id);
    const day = await this._currentDay(userId);
    return serializeGoal(detail, { detail: true, day });
  }

  async deleteGoal(userId, goalId) {
    const goal = await this._getOwnedGoal(userId, goalId);
    await this.goalRepo.deleteGoal(goal.id);
    return { message: "Goal deleted." };
  }
}

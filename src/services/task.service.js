import { AppError } from "../lib/app-error.js";
import { appDay } from "../lib/diary-day.js";
import { dateOnlyToDate, toDateOnly } from "../lib/date-only.js";
import { parsePagination, paginate } from "../lib/pagination.js";
import {
  fieldError,
  notFound,
  normalizeTitle,
  normalizeNullableDateOnly,
  normalizeBoolean,
} from "../lib/input-rules.js";

const DUE_ALIASES = {
  overdue: "overdue",
  due_today: "due_today",
  today: "due_today",
  upcoming: "upcoming",
  none: "none",
};

export function serializeTask(task) {
  return {
    id: task.id,
    goalId: task.goalId,
    milestoneId: task.milestoneId ?? null,
    title: task.title,
    dueDate: toDateOnly(task.dueDate),
    completedAt: task.completedAt ?? null,
    createdAt: task.createdAt,
    updatedAt: task.updatedAt,
  };
}

export class TaskService {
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

  async _getOwnedTask(userId, taskId) {
    const task = await this.goalRepo.findTaskForUser(userId, taskId);
    if (!task) throw notFound("Task not found.");
    return task;
  }

  async _resolveTaskMilestone(userId, goalId, milestoneId) {
    if (milestoneId === undefined || milestoneId === null) return null;
    if (typeof milestoneId !== "number" || !Number.isInteger(milestoneId) || milestoneId < 1) {
      throw fieldError("milestoneId", "milestoneId must be a positive integer.");
    }
    const milestone = await this.goalRepo.findMilestoneForOwner(userId, milestoneId);
    if (!milestone || milestone.goalId !== goalId) {
      throw fieldError("milestoneId", "Milestone does not belong to the selected goal.");
    }
    return milestone.id;
  }

  async listTasks(userId, goalId, { milestoneId, status, due, limit, cursor } = {}) {
    const goal = await this._getOwnedGoal(userId, goalId);

    let normalizedMilestoneId;
    if (milestoneId !== undefined && milestoneId !== "") {
      const parsed = Number(milestoneId);
      if (!Number.isInteger(parsed) || parsed < 1) {
        throw fieldError("milestoneId", "milestoneId must be a positive integer.");
      }
      normalizedMilestoneId = parsed;
    }

    let normalizedStatus;
    if (status !== undefined && status !== "") {
      if (status !== "open" && status !== "completed") {
        throw fieldError("status", "status must be one of: open, completed.");
      }
      normalizedStatus = status;
    }

    let normalizedDue;
    if (due !== undefined && due !== "") {
      normalizedDue = DUE_ALIASES[due];
      if (!normalizedDue) {
        throw fieldError("due", "due must be one of: overdue, due_today, upcoming, none.");
      }
    }

    const { limit: perPage, offset } = parsePagination({ limit, cursor });
    const today = await this._currentDay(userId);
    const rows = await this.goalRepo.listTasksForGoal(userId, goal.id, {
      milestoneId: normalizedMilestoneId,
      status: normalizedStatus,
      due: normalizedDue,
      today: dateOnlyToDate(today),
      skip: offset,
      take: perPage + 1,
    });
    const page = paginate(rows, { limit: perPage, offset });
    return { items: page.items.map(serializeTask), nextCursor: page.nextCursor };
  }

  async getTask(userId, taskId) {
    const task = await this._getOwnedTask(userId, taskId);
    return serializeTask(task);
  }

  async createTask(userId, goalId, input = {}) {
    const goal = await this._getOwnedGoal(userId, goalId);
    const title = normalizeTitle(input.title, "title");
    const dueDate = input.dueDate === undefined
      ? null
      : normalizeNullableDateOnly(input.dueDate, "dueDate");
    const milestoneId = await this._resolveTaskMilestone(userId, goal.id, input.milestoneId);
    const task = await this.goalRepo.createTask({
      goalId: goal.id,
      milestoneId,
      title,
      dueDate,
    });
    return serializeTask(task);
  }

  async updateTask(userId, taskId, changes = {}) {
    const task = await this._getOwnedTask(userId, taskId);
    const data = {};

    if (changes.title !== undefined) data.title = normalizeTitle(changes.title, "title");
    if (changes.dueDate !== undefined) {
      data.dueDate = normalizeNullableDateOnly(changes.dueDate, "dueDate");
    }
    if (changes.milestoneId !== undefined) {
      if (changes.milestoneId === null) {
        data.milestoneId = null;
      } else {
        data.milestoneId = await this._resolveTaskMilestone(userId, task.goalId, changes.milestoneId);
      }
    }
    if (changes.completed !== undefined) {
      const completed = normalizeBoolean(changes.completed, "completed");
      data.completedAt = completed ? (task.completedAt ?? this.now()) : null;
    }

    if (Object.keys(data).length === 0) {
      throw fieldError(
        "request",
        "At least one of title, dueDate, milestoneId or completed must be provided.",
      );
    }

    const updated = await this.goalRepo.updateTask(task.id, data);
    return serializeTask(updated);
  }

  async deleteTask(userId, taskId) {
    const task = await this._getOwnedTask(userId, taskId);
    await this.goalRepo.deleteTask(task.id);
    return { message: "Task deleted." };
  }
}

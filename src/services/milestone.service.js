import { serializeMilestone } from "./habit.service.js";
import {
  fieldError,
  notFound,
  normalizeTitle,
  normalizeDescription,
  normalizeNullableDateOnly,
  normalizePosition,
  normalizeBoolean,
} from "../lib/input-rules.js";

export class MilestoneService {
  constructor(goalRepo, authRepo, { now = () => new Date() } = {}) {
    this.goalRepo = goalRepo;
    this.authRepo = authRepo;
    this.now = now;
  }

  async _getOwnedGoal(userId, goalId) {
    const goal = await this.goalRepo.findGoalForUser(userId, goalId);
    if (!goal) throw notFound("Goal not found.");
    return goal;
  }

  async _getOwnedMilestone(userId, milestoneId) {
    const milestone = await this.goalRepo.findMilestoneForOwner(userId, milestoneId);
    if (!milestone) throw notFound("Milestone not found.");
    return milestone;
  }

  async listMilestones(userId, goalId) {
    const goal = await this._getOwnedGoal(userId, goalId);
    const milestones = await this.goalRepo.listMilestonesForGoal(goal.id);
    return milestones.map(serializeMilestone);
  }

  async getMilestone(userId, milestoneId) {
    const milestone = await this._getOwnedMilestone(userId, milestoneId);
    return serializeMilestone(milestone);
  }

  async createMilestone(userId, goalId, input = {}) {
    const goal = await this._getOwnedGoal(userId, goalId);
    const title = normalizeTitle(input.title, "title");
    const description = input.description === undefined
      ? null
      : normalizeDescription(input.description, "description");
    const dueDate = input.dueDate === undefined
      ? null
      : normalizeNullableDateOnly(input.dueDate, "dueDate");
    const data = { title, description, dueDate };
    if (input.position !== undefined) {
      data.position = normalizePosition(input.position, "position");
    }
    const milestone = await this.goalRepo.createMilestone(goal.id, data);
    return serializeMilestone(milestone);
  }

  async updateMilestone(userId, milestoneId, changes = {}) {
    const milestone = await this._getOwnedMilestone(userId, milestoneId);
    const data = {};

    if (changes.title !== undefined) data.title = normalizeTitle(changes.title, "title");
    if (changes.description !== undefined) {
      data.description = normalizeDescription(changes.description, "description");
    }
    if (changes.dueDate !== undefined) {
      data.dueDate = normalizeNullableDateOnly(changes.dueDate, "dueDate");
    }
    if (changes.position !== undefined) {
      data.position = normalizePosition(changes.position, "position");
    }
    if (changes.completed !== undefined) {
      const completed = normalizeBoolean(changes.completed, "completed");
      data.completedAt = completed ? (milestone.completedAt ?? this.now()) : null;
    }

    if (Object.keys(data).length === 0) {
      throw fieldError(
        "request",
        "At least one of title, description, dueDate, position or completed must be provided.",
      );
    }

    const updated = await this.goalRepo.updateMilestone(milestone.id, data);
    return serializeMilestone(updated);
  }

  async deleteMilestone(userId, milestoneId) {
    const milestone = await this._getOwnedMilestone(userId, milestoneId);
    await this.goalRepo.deleteMilestone(milestone.id);
    return { message: "Milestone deleted." };
  }

  async reorderMilestones(userId, goalId, input = {}) {
    const goal = await this._getOwnedGoal(userId, goalId);
    const { milestoneIds } = input;
    if (!Array.isArray(milestoneIds)) {
      throw fieldError("milestoneIds", "milestoneIds must be an array of milestone ids.");
    }
    if (milestoneIds.some((id) => !Number.isInteger(id) || id < 1)) {
      throw fieldError("milestoneIds", "milestoneIds must contain positive integers.");
    }
    const unique = new Set(milestoneIds);
    if (unique.size !== milestoneIds.length) {
      throw fieldError("milestoneIds", "milestoneIds must not contain duplicates.");
    }

    const existing = await this.goalRepo.listMilestonesForGoal(goal.id);
    const existingIds = new Set(existing.map((milestone) => milestone.id));
    if (
      unique.size !== existingIds.size ||
      milestoneIds.some((id) => !existingIds.has(id))
    ) {
      throw fieldError(
        "milestoneIds",
        "milestoneIds must contain every milestone of the goal exactly once.",
      );
    }

    const reordered = await this.goalRepo.reorderMilestones(goal.id, milestoneIds);
    return reordered.map(serializeMilestone);
  }
}

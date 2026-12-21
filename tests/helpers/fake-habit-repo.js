// In-memory stand-in for HabitRepository (no PostgreSQL needed for tests).
// Mirrors the ownership filters, default-goal resolution and cascade deletes of
// the Prisma repository closely enough for service and HTTP tests.
export class FakeHabitRepo {
  constructor() {
    this.goals = new Map();
    this.milestones = new Map();
    this.habits = new Map();
    this.months = new Map();
    this.schedules = new Map(); // habitId -> schedule rows
    this.nextGoalId = 1;
    this.nextMilestoneId = 1;
    this.nextHabitId = 1;
    this.nextMonthId = 1;
  }

  seedGoal(userId, data = {}) {
    const now = new Date();
    const goal = {
      id: this.nextGoalId++,
      userId,
      year: data.year ?? 2026,
      title: data.title ?? "Goal",
      description: data.description ?? null,
      isDefault: data.isDefault ?? false,
      archivedAt: data.archivedAt ?? null,
      createdAt: now,
      updatedAt: now,
    };
    this.goals.set(goal.id, goal);
    return goal;
  }

  seedMilestone(goalId, data = {}) {
    const now = new Date();
    const milestone = {
      id: this.nextMilestoneId++,
      goalId,
      title: data.title ?? "Milestone",
      description: data.description ?? null,
      dueDate: data.dueDate ?? null,
      position: data.position ?? 0,
      completedAt: data.completedAt ?? null,
      createdAt: now,
      updatedAt: now,
    };
    this.milestones.set(milestone.id, milestone);
    return milestone;
  }

  async findGoalForUser(userId, goalId) {
    const goal = this.goals.get(goalId);
    if (!goal || goal.userId !== userId) return null;
    return { ...goal };
  }

  async findMilestoneForUser(userId, goalId, milestoneId) {
    const milestone = this.milestones.get(milestoneId);
    const goal = this.goals.get(goalId);
    if (!milestone || !goal || goal.userId !== userId || milestone.goalId !== goalId) return null;
    return { id: milestone.id, goalId: milestone.goalId };
  }

  async findActiveDefaultGoal(userId, year) {
    const goal = [...this.goals.values()].find(
      (g) => g.userId === userId && g.year === year && g.isDefault && !g.archivedAt,
    );
    return goal ? { ...goal } : null;
  }

  _hydrate(habit, { allSchedules = false } = {}) {
    const goal = this.goals.get(habit.goalId);
    const milestone = habit.milestoneId ? this.milestones.get(habit.milestoneId) : null;
    const schedules = [...(this.schedules.get(habit.id) || [])]
      .sort((a, b) => b.effectiveFrom.getTime() - a.effectiveFrom.getTime())
      .map((s) => ({ ...s }));
    const months = [...this.months.values()]
      .filter((m) => m.habitId === habit.id)
      .sort((a, b) => a.month.getTime() - b.month.getTime())
      .map((m) => ({ ...m }));

    return {
      ...habit,
      goal: goal
        ? {
            id: goal.id,
            year: goal.year,
            title: goal.title,
            description: goal.description,
            archivedAt: goal.archivedAt,
          }
        : null,
      milestone: milestone
        ? {
            id: milestone.id,
            title: milestone.title,
            description: milestone.description,
            dueDate: milestone.dueDate,
            position: milestone.position,
            completedAt: milestone.completedAt,
          }
        : null,
      schedules: allSchedules ? schedules : schedules.slice(0, 1),
      months,
    };
  }

  async listHabitsForUser(userId, { includeArchived = false } = {}) {
    return [...this.habits.values()]
      .filter((habit) => this.goals.get(habit.goalId)?.userId === userId)
      .filter((habit) => {
        if (includeArchived) return true;
        const goal = this.goals.get(habit.goalId);
        return !habit.archivedAt && !goal?.archivedAt;
      })
      .sort((a, b) => a.createdAt - b.createdAt || a.id - b.id)
      .map((habit) => this._hydrate(habit));
  }

  async findHabitForUser(userId, habitId) {
    const habit = this.habits.get(habitId);
    if (!habit) return null;
    const goal = this.goals.get(habit.goalId);
    if (!goal || goal.userId !== userId) return null;
    return this._hydrate(habit, { allSchedules: true });
  }

  async createHabit({ userId, year, goalId, defaultGoalTitle, milestoneId, title, schedule, months }) {
    const now = new Date();
    let resolvedGoalId = goalId;
    if (!resolvedGoalId) {
      const existing = await this.findActiveDefaultGoal(userId, year);
      if (existing) {
        resolvedGoalId = existing.id;
      } else {
        resolvedGoalId = this.seedGoal(userId, {
          year,
          title: defaultGoalTitle,
          isDefault: true,
        }).id;
      }
    }

    const habit = {
      id: this.nextHabitId++,
      goalId: resolvedGoalId,
      milestoneId: milestoneId ?? null,
      title,
      archivedAt: null,
      createdAt: now,
      updatedAt: now,
    };
    this.habits.set(habit.id, habit);
    this.schedules.set(habit.id, [{ habitId: habit.id, ...schedule, createdAt: now }]);
    for (const month of months) {
      const row = {
        id: this.nextMonthId++,
        habitId: habit.id,
        month: month.month,
        description: month.description,
        completedAt: null,
        createdAt: now,
        updatedAt: now,
      };
      this.months.set(row.id, row);
    }
    return this._hydrate(habit, { allSchedules: true });
  }

  async updateHabit(habitId, data) {
    const habit = this.habits.get(habitId);
    if (!habit) {
      const err = new Error("Record not found");
      err.code = "P2025";
      throw err;
    }
    Object.assign(habit, data, { updatedAt: new Date() });
    return this._hydrate(habit, { allSchedules: true });
  }

  async deleteHabit(habitId) {
    if (!this.habits.has(habitId)) {
      const err = new Error("Record not found");
      err.code = "P2025";
      throw err;
    }
    this.habits.delete(habitId);
    this.schedules.delete(habitId);
    for (const [id, month] of this.months) {
      if (month.habitId === habitId) this.months.delete(id);
    }
    return { id: habitId };
  }

  async updateHabitMonth(monthId, data) {
    const month = this.months.get(monthId);
    if (!month) {
      const err = new Error("Record not found");
      err.code = "P2025";
      throw err;
    }
    Object.assign(month, data, { updatedAt: new Date() });
    return { ...month };
  }
}

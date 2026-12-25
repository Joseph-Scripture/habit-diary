function compareTasks(a, b) {
  const aDone = a.completedAt ? a.completedAt.getTime() : null;
  const bDone = b.completedAt ? b.completedAt.getTime() : null;
  if (aDone === null && bDone !== null) return -1;
  if (aDone !== null && bDone === null) return 1;
  if (aDone !== null && bDone !== null && aDone !== bDone) return aDone - bDone;

  const aDue = a.dueDate ? a.dueDate.getTime() : null;
  const bDue = b.dueDate ? b.dueDate.getTime() : null;
  if (aDue === null && bDue !== null) return 1;
  if (aDue !== null && bDue === null) return -1;
  if (aDue !== null && bDue !== null && aDue !== bDue) return aDue - bDue;

  if (a.createdAt.getTime() !== b.createdAt.getTime()) return a.createdAt - b.createdAt;
  return a.id - b.id;
}

// In-memory stand-in for HabitRepository (no PostgreSQL needed for tests).
// Mirrors the ownership filters, default-goal resolution and cascade deletes of
// the Prisma repository closely enough for service and HTTP tests.
export class FakeHabitRepo {
  constructor() {
    this.goals = new Map();
    this.milestones = new Map();
    this.tasks = new Map();
    this.habits = new Map();
    this.months = new Map();
    this.schedules = new Map(); // habitId -> schedule rows
    this.checkIns = new Map(); // `${habitId}|YYYY-MM-DD` -> check-in row
    this.nextGoalId = 1;
    this.nextMilestoneId = 1;
    this.nextTaskId = 1;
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

  seedTask(goalId, data = {}) {
    const now = new Date();
    const task = {
      id: this.nextTaskId++,
      goalId,
      milestoneId: data.milestoneId ?? null,
      title: data.title ?? "Task",
      dueDate: data.dueDate ?? null,
      completedAt: data.completedAt ?? null,
      createdAt: data.createdAt ?? now,
      updatedAt: now,
    };
    this.tasks.set(task.id, task);
    return task;
  }

  async findGoalForUser(userId, goalId) {
    const goal = this.goals.get(goalId);
    if (!goal || goal.userId !== userId || goal.isDefault) return null;
    return { ...goal };
  }

  async findMilestoneForOwner(userId, milestoneId) {
    const milestone = this.milestones.get(milestoneId);
    const goal = milestone ? this.goals.get(milestone.goalId) : null;
    if (!milestone || !goal || goal.userId !== userId || goal.isDefault) return null;
    return { ...milestone };
  }

  _goalCounts(goal) {
    const milestones = [...this.milestones.values()].filter((m) => m.goalId === goal.id).length;
    const goalHabits = [...this.habits.values()].filter((h) => h.goalId === goal.id);
    const tasks = [...this.tasks.values()].filter((t) => t.goalId === goal.id).length;
    const checkIns = goalHabits.reduce(
      (sum, habit) => sum + [...this.checkIns.values()].filter((c) => c.habitId === habit.id).length,
      0,
    );
    const schedules = goalHabits.reduce(
      (sum, habit) => sum + (this.schedules.get(habit.id) || []).length,
      0,
    );
    return {
      _count: { milestones, habits: goalHabits.length, tasks },
      checkInCount: checkIns,
      scheduleCount: schedules,
    };
  }

  async listGoalsForUser(userId, { year, archived = false, skip = 0, take = 20 } = {}) {
    return [...this.goals.values()]
      .filter((goal) => goal.userId === userId && !goal.isDefault)
      .filter((goal) => (year === undefined ? true : goal.year === year))
      .filter((goal) => (archived ? goal.archivedAt !== null : goal.archivedAt === null))
      .sort((a, b) => {
        const aa = a.archivedAt ? a.archivedAt.getTime() : -Infinity;
        const ba = b.archivedAt ? b.archivedAt.getTime() : -Infinity;
        if (aa !== ba) return aa - ba;
        if (a.year !== b.year) return b.year - a.year;
        if (a.createdAt.getTime() !== b.createdAt.getTime()) return a.createdAt - b.createdAt;
        return a.id - b.id;
      })
      .slice(skip, skip + take)
      .map((goal) => ({ ...goal, ...this._goalCounts(goal) }));
  }

  async findGoalDetailForUser(userId, goalId) {
    const goal = this.goals.get(goalId);
    if (!goal || goal.userId !== userId || goal.isDefault) return null;
    const milestones = await this.listMilestonesForGoal(goal.id);
    const goalHabits = [...this.habits.values()]
      .filter((habit) => habit.goalId === goal.id)
      .sort((a, b) => a.createdAt - b.createdAt || a.id - b.id)
      .map((habit) => ({
        ...this._hydrate(habit),
        _count: {
          checkIns: [...this.checkIns.values()].filter((c) => c.habitId === habit.id).length,
          schedules: (this.schedules.get(habit.id) || []).length,
        },
      }));
    const tasks = [...this.tasks.values()]
      .filter((task) => task.goalId === goal.id)
      .sort((a, b) => compareTasks(a, b))
      .map((task) => ({ ...task }));
    return {
      ...goal,
      ...this._goalCounts(goal),
      milestones,
      habits: goalHabits,
      tasks,
    };
  }

  async createGoal({ userId, year, title, description }) {
    const goal = this.seedGoal(userId, { year, title, description, isDefault: false });
    return { ...goal, _count: { milestones: 0, habits: 0, tasks: 0 } };
  }

  async updateGoal(goalId, data) {
    const goal = this.goals.get(goalId);
    if (!goal) {
      const err = new Error("Record not found");
      err.code = "P2025";
      throw err;
    }
    Object.assign(goal, data, { updatedAt: new Date() });
    return { ...goal };
  }

  async deleteGoal(goalId) {
    const goal = this.goals.get(goalId);
    if (!goal) {
      const err = new Error("Record not found");
      err.code = "P2025";
      throw err;
    }
    for (const [id, milestone] of this.milestones) {
      if (milestone.goalId === goalId) this.milestones.delete(id);
    }
    for (const [id, task] of this.tasks) {
      if (task.goalId === goalId) this.tasks.delete(id);
    }
    for (const [id, habit] of this.habits) {
      if (habit.goalId === goalId) await this.deleteHabit(id);
    }
    this.goals.delete(goalId);
    return { id: goalId };
  }

  async listMilestonesForGoal(goalId) {
    return [...this.milestones.values()]
      .filter((milestone) => milestone.goalId === goalId)
      .sort((a, b) => a.position - b.position || a.id - b.id)
      .map((milestone) => ({ ...milestone }));
  }

  async createMilestone(goalId, data) {
    const now = new Date();
    let position = data.position;
    if (position === undefined) {
      const existing = await this.listMilestonesForGoal(goalId);
      position = existing.reduce((max, m) => Math.max(max, m.position), -1) + 1;
    }
    const milestone = {
      id: this.nextMilestoneId++,
      goalId,
      title: data.title,
      description: data.description ?? null,
      dueDate: data.dueDate ?? null,
      position,
      completedAt: null,
      createdAt: now,
      updatedAt: now,
    };
    this.milestones.set(milestone.id, milestone);
    return { ...milestone };
  }

  async updateMilestone(milestoneId, data) {
    const milestone = this.milestones.get(milestoneId);
    if (!milestone) {
      const err = new Error("Record not found");
      err.code = "P2025";
      throw err;
    }
    Object.assign(milestone, data, { updatedAt: new Date() });
    return { ...milestone };
  }

  async deleteMilestone(milestoneId) {
    if (!this.milestones.has(milestoneId)) {
      const err = new Error("Record not found");
      err.code = "P2025";
      throw err;
    }
    // Mirrors the BEFORE DELETE trigger that unlinks habits and tasks.
    for (const habit of this.habits.values()) {
      if (habit.milestoneId === milestoneId) habit.milestoneId = null;
    }
    for (const task of this.tasks.values()) {
      if (task.milestoneId === milestoneId) task.milestoneId = null;
    }
    this.milestones.delete(milestoneId);
    return { id: milestoneId };
  }

  async reorderMilestones(goalId, milestoneIds) {
    const now = new Date();
    milestoneIds.forEach((milestoneId, index) => {
      const milestone = this.milestones.get(milestoneId);
      if (milestone && milestone.goalId === goalId) {
        milestone.position = index;
        milestone.updatedAt = now;
      }
    });
    return this.listMilestonesForGoal(goalId);
  }

  async listTasksForGoal(
    userId,
    goalId,
    { milestoneId, status, due, today, skip = 0, take = 20 } = {},
  ) {
    const goal = this.goals.get(goalId);
    if (!goal || goal.userId !== userId || goal.isDefault) return [];
    const todayKey = this._dayKey(today);
    return [...this.tasks.values()]
      .filter((task) => task.goalId === goalId)
      .filter((task) => (milestoneId === undefined || milestoneId === null ? true : task.milestoneId === milestoneId))
      .filter((task) => {
        if (status === "open") return task.completedAt === null;
        if (status === "completed") return task.completedAt !== null;
        return true;
      })
      .filter((task) => {
        if (!due) return true;
        if (due === "none") return task.dueDate === null;
        if (task.dueDate === null) return false;
        const key = this._dayKey(task.dueDate);
        if (due === "overdue") return key < todayKey;
        if (due === "due_today") return key === todayKey;
        return key > todayKey;
      })
      .sort(compareTasks)
      .slice(skip, skip + take)
      .map((task) => ({ ...task }));
  }

  async findTaskForUser(userId, taskId) {
    const task = this.tasks.get(taskId);
    const goal = task ? this.goals.get(task.goalId) : null;
    if (!task || !goal || goal.userId !== userId || goal.isDefault) return null;
    return { ...task };
  }

  async createTask({ goalId, milestoneId, title, dueDate }) {
    const task = this.seedTask(goalId, { milestoneId, title, dueDate });
    return { ...task };
  }

  async updateTask(taskId, data) {
    const task = this.tasks.get(taskId);
    if (!task) {
      const err = new Error("Record not found");
      err.code = "P2025";
      throw err;
    }
    Object.assign(task, data, { updatedAt: new Date() });
    return { ...task };
  }

  async deleteTask(taskId) {
    if (!this.tasks.has(taskId)) {
      const err = new Error("Record not found");
      err.code = "P2025";
      throw err;
    }
    this.tasks.delete(taskId);
    return { id: taskId };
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
            isDefault: goal.isDefault,
            archivedAt: goal.archivedAt,
          }
        : null,
      milestone: milestone
        ? {
            id: milestone.id,
            goalId: milestone.goalId,
            title: milestone.title,
            description: milestone.description,
            dueDate: milestone.dueDate,
            position: milestone.position,
            completedAt: milestone.completedAt,
            createdAt: milestone.createdAt,
            updatedAt: milestone.updatedAt,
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
    for (const [key, row] of this.checkIns) {
      if (row.habitId === habitId) this.checkIns.delete(key);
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

  // ── Schedule versions ────────────────────────────────────────────────────

  _dayKey(day) {
    return (day instanceof Date ? day.toISOString() : String(day)).slice(0, 10);
  }

  async findSchedule(habitId, effectiveFrom) {
    const row = (this.schedules.get(habitId) || []).find(
      (s) => this._dayKey(s.effectiveFrom) === this._dayKey(effectiveFrom),
    );
    return row ? { ...row } : null;
  }

  async createSchedule(habitId, data) {
    const rows = this.schedules.get(habitId) || [];
    if (rows.some((s) => this._dayKey(s.effectiveFrom) === this._dayKey(data.effectiveFrom))) {
      const err = new Error("Unique constraint failed");
      err.code = "P2002";
      throw err;
    }
    const row = { habitId, ...data, createdAt: new Date() };
    rows.push(row);
    this.schedules.set(habitId, rows);
    return { ...row };
  }

  async updateSchedule(habitId, effectiveFrom, data) {
    const rows = this.schedules.get(habitId) || [];
    const row = rows.find((s) => this._dayKey(s.effectiveFrom) === this._dayKey(effectiveFrom));
    if (!row) {
      const err = new Error("Record not found");
      err.code = "P2025";
      throw err;
    }
    Object.assign(row, data);
    return { ...row };
  }

  // ── Check-ins ─────────────────────────────────────────────────────────────

  _checkInKey(habitId, day) {
    return `${habitId}|${this._dayKey(day)}`;
  }

  async findCheckIn(habitId, day) {
    const row = this.checkIns.get(this._checkInKey(habitId, day));
    return row ? { ...row } : null;
  }

  async upsertCheckIn(habitId, day, { status, amount }) {
    const key = this._checkInKey(habitId, day);
    const existing = this.checkIns.get(key);
    if (existing) {
      existing.status = status;
      existing.amount = amount;
      existing.updatedAt = new Date();
      return { ...existing };
    }
    const now = new Date();
    const row = {
      habitId,
      day: new Date(`${this._dayKey(day)}T00:00:00.000Z`),
      status,
      amount,
      createdAt: now,
      updatedAt: now,
    };
    this.checkIns.set(key, row);
    return { ...row };
  }

  async deleteCheckIn(habitId, day) {
    const key = this._checkInKey(habitId, day);
    if (!this.checkIns.has(key)) {
      const err = new Error("Record not found");
      err.code = "P2025";
      throw err;
    }
    this.checkIns.delete(key);
    return { habitId, day };
  }

  async listCheckInsForHabit(habitId, { from, to }) {
    const fromTime = new Date(`${this._dayKey(from)}T00:00:00.000Z`).getTime();
    const toTime = new Date(`${this._dayKey(to)}T00:00:00.000Z`).getTime();
    return [...this.checkIns.values()]
      .filter((row) => row.habitId === habitId)
      .filter((row) => {
        const t = new Date(`${this._dayKey(row.day)}T00:00:00.000Z`).getTime();
        return t >= fromTime && t <= toTime;
      })
      .sort((a, b) => new Date(a.day) - new Date(b.day))
      .map((row) => ({ ...row }));
  }

  // ── Today ─────────────────────────────────────────────────────────────────

  async listDueTasksForToday(userId, { day }) {
    const dayKey = this._dayKey(day);
    return [...this.tasks.values()]
      .filter((task) => {
        if (task.completedAt !== null || task.dueDate === null) return false;
        const goal = this.goals.get(task.goalId);
        if (!goal || goal.userId !== userId || goal.archivedAt) return false;
        return this._dayKey(task.dueDate) <= dayKey;
      })
      .sort((a, b) => {
        const dueA = this._dayKey(a.dueDate);
        const dueB = this._dayKey(b.dueDate);
        if (dueA !== dueB) return dueA < dueB ? -1 : 1;
        if (a.createdAt.getTime() !== b.createdAt.getTime()) return a.createdAt - b.createdAt;
        return a.id - b.id;
      })
      .map((task) => {
        const goal = this.goals.get(task.goalId);
        const milestone = task.milestoneId ? this.milestones.get(task.milestoneId) : null;
        return {
          ...task,
          goal: { id: goal.id, title: goal.title },
          milestone: milestone ? { id: milestone.id, title: milestone.title } : null,
        };
      });
  }

  async countActiveGoalMilestones(userId, { completed } = {}) {
    return [...this.milestones.values()].filter((milestone) => {
      const goal = this.goals.get(milestone.goalId);
      if (!goal || goal.userId !== userId || goal.archivedAt) return false;
      if (completed === true) return milestone.completedAt !== null;
      if (completed === false) return milestone.completedAt === null;
      return true;
    }).length;
  }

  _listDatedMilestones(userId, predicate, take) {
    return [...this.milestones.values()]
      .filter((milestone) => {
        if (milestone.completedAt !== null || milestone.dueDate === null) return false;
        const goal = this.goals.get(milestone.goalId);
        if (!goal || goal.userId !== userId || goal.archivedAt) return false;
        return predicate(this._dayKey(milestone.dueDate));
      })
      .sort((a, b) => {
        const dueA = this._dayKey(a.dueDate);
        const dueB = this._dayKey(b.dueDate);
        if (dueA !== dueB) return dueA < dueB ? -1 : 1;
        return a.id - b.id;
      })
      .slice(0, take)
      .map((milestone) => {
        const goal = this.goals.get(milestone.goalId);
        return { ...milestone, goal: { id: goal.id, title: goal.title } };
      });
  }

  async listOverdueMilestonesForUser(userId, { day, take }) {
    const dayKey = this._dayKey(day);
    return this._listDatedMilestones(userId, (due) => due < dayKey, take);
  }

  async listMilestonesDueOnForUser(userId, { day, take }) {
    const dayKey = this._dayKey(day);
    return this._listDatedMilestones(userId, (due) => due === dayKey, take);
  }

  async listUpcomingMilestonesForUser(userId, { day, take }) {
    const dayKey = this._dayKey(day);
    return this._listDatedMilestones(userId, (due) => due > dayKey, take);
  }

  async listHabitsForToday(userId, { day, monthStart, nextMonthStart }) {
    const dayTime = new Date(`${this._dayKey(day)}T00:00:00.000Z`).getTime();
    const monthStartTime = new Date(`${this._dayKey(monthStart)}T00:00:00.000Z`).getTime();
    const nextMonthTime = new Date(`${this._dayKey(nextMonthStart)}T00:00:00.000Z`).getTime();

    return [...this.habits.values()]
      .filter((habit) => {
        const goal = this.goals.get(habit.goalId);
        if (!goal || goal.userId !== userId || goal.archivedAt || habit.archivedAt) return false;
        return (this.schedules.get(habit.id) || []).some(
          (s) => new Date(s.effectiveFrom).getTime() <= dayTime,
        );
      })
      .sort((a, b) => a.createdAt - b.createdAt || a.id - b.id)
      .map((habit) => {
        const goal = this.goals.get(habit.goalId);
        const milestone = habit.milestoneId ? this.milestones.get(habit.milestoneId) : null;
        const schedules = [...(this.schedules.get(habit.id) || [])]
          .filter((s) => new Date(s.effectiveFrom).getTime() <= dayTime)
          .sort((a, b) => new Date(b.effectiveFrom) - new Date(a.effectiveFrom))
          .slice(0, 1)
          .map((s) => ({ ...s }));
        const checkIns = [...this.checkIns.values()]
          .filter((c) => {
            if (c.habitId !== habit.id) return false;
            const t = new Date(`${this._dayKey(c.day)}T00:00:00.000Z`).getTime();
            return t >= monthStartTime && t < nextMonthTime;
          })
          .sort((a, b) => new Date(a.day) - new Date(b.day))
          .map((c) => ({ ...c }));
        return {
          ...habit,
          goal: {
            id: goal.id,
            year: goal.year,
            title: goal.title,
            description: goal.description,
            isDefault: goal.isDefault,
            archivedAt: goal.archivedAt,
          },
          milestone: milestone
            ? {
                id: milestone.id,
                goalId: milestone.goalId,
                title: milestone.title,
                description: milestone.description,
                dueDate: milestone.dueDate,
                position: milestone.position,
                completedAt: milestone.completedAt,
                createdAt: milestone.createdAt,
                updatedAt: milestone.updatedAt,
              }
            : null,
          schedules,
          checkIns,
        };
      });
  }
}

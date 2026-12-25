const GOAL_COUNTS = {
  select: {
    milestones: true,
    habits: true,
    tasks: true,
  },
};

const GOAL_BASIC_SELECT = {
  id: true,
  year: true,
  title: true,
  description: true,
  isDefault: true,
  archivedAt: true,
};

const MILESTONE_BASIC_SELECT = {
  id: true,
  goalId: true,
  title: true,
  description: true,
  dueDate: true,
  position: true,
  completedAt: true,
  createdAt: true,
  updatedAt: true,
};

const TASK_ORDER = [
  { completedAt: { sort: "asc", nulls: "first" } },
  { dueDate: { sort: "asc", nulls: "last" } },
  { createdAt: "asc" },
  { id: "asc" },
];

const GOAL_ORDER = [
  { archivedAt: { sort: "asc", nulls: "first" } },
  { year: "desc" },
  { createdAt: "asc" },
  { id: "asc" },
];

const GOAL_DETAIL_INCLUDE = {
  _count: GOAL_COUNTS,
  milestones: { orderBy: [{ position: "asc" }, { id: "asc" }] },
  habits: {
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    include: {
      goal: { select: GOAL_BASIC_SELECT },
      milestone: { select: MILESTONE_BASIC_SELECT },
      schedules: { orderBy: { effectiveFrom: "desc" } },
      months: { orderBy: { month: "asc" } },
      _count: { select: { checkIns: true, schedules: true } },
    },
  },
  tasks: { orderBy: TASK_ORDER },
};

export class GoalRepository {
  constructor(db) {
    this.db = db;
  }

  // ── Goals ─────────────────────────────────────────────────────────────────

  async _attachGoalCounts(goals) {
    if (goals.length === 0) return [];
    const ids = goals.map((goal) => goal.id);
    const habitCounts = await this.db.habit.findMany({
      where: { goalId: { in: ids } },
      select: {
        goalId: true,
        _count: { select: { checkIns: true, schedules: true } },
      },
    });
    const extras = new Map(ids.map((id) => [id, { checkIns: 0, schedules: 0 }]));
    for (const habit of habitCounts) {
      const extra = extras.get(habit.goalId);
      if (!extra) continue;
      extra.checkIns += habit._count.checkIns;
      extra.schedules += habit._count.schedules;
    }
    return goals.map((goal) => ({
      ...goal,
      checkInCount: extras.get(goal.id)?.checkIns ?? 0,
      scheduleCount: extras.get(goal.id)?.schedules ?? 0,
    }));
  }

  async listGoalsForUser(userId, { year, archived = false, skip = 0, take = 20 } = {}) {
    const where = { userId, isDefault: false };
    if (year !== undefined) where.year = year;
    where.archivedAt = archived ? { not: null } : null;

    const goals = await this.db.goal.findMany({
      where,
      include: { _count: GOAL_COUNTS },
      orderBy: GOAL_ORDER,
      skip,
      take,
    });
    return this._attachGoalCounts(goals);
  }

  findGoalForUser(userId, goalId) {
    return this.db.goal.findFirst({
      where: { id: goalId, userId, isDefault: false },
    });
  }

  findGoalDetailForUser(userId, goalId) {
    return this.db.goal.findFirst({
      where: { id: goalId, userId, isDefault: false },
      include: GOAL_DETAIL_INCLUDE,
    });
  }

  createGoal({ userId, year, title, description }) {
    return this.db.goal.create({
      data: { userId, year, title, description },
      include: { _count: GOAL_COUNTS },
    });
  }

  updateGoal(goalId, data) {
    return this.db.goal.update({ where: { id: goalId }, data });
  }

  deleteGoal(goalId) {
    return this.db.goal.delete({ where: { id: goalId } });
  }

  // ── Milestones ────────────────────────────────────────────────────────────

  listMilestonesForGoal(goalId) {
    return this.db.milestone.findMany({
      where: { goalId },
      orderBy: [{ position: "asc" }, { id: "asc" }],
    });
  }

  findMilestoneForOwner(userId, milestoneId) {
    return this.db.milestone.findFirst({
      where: { id: milestoneId, goal: { userId, isDefault: false } },
    });
  }

  createMilestone(goalId, data) {
    return this.db.$transaction(async (tx) => {
      let { position } = data;
      if (position === undefined) {
        const aggregate = await tx.milestone.aggregate({
          where: { goalId },
          _max: { position: true },
        });
        position = (aggregate._max.position ?? -1) + 1;
      }
      return tx.milestone.create({
        data: { goalId, ...data, position },
      });
    });
  }

  updateMilestone(milestoneId, data) {
    return this.db.milestone.update({ where: { id: milestoneId }, data });
  }

  deleteMilestone(milestoneId) {
    return this.db.milestone.delete({ where: { id: milestoneId } });
  }

  reorderMilestones(goalId, milestoneIds) {
    return this.db.$transaction(async (tx) => {
      for (let index = 0; index < milestoneIds.length; index += 1) {
        await tx.milestone.update({
          where: { id: milestoneIds[index] },
          data: { position: index },
        });
      }
      return tx.milestone.findMany({
        where: { goalId },
        orderBy: [{ position: "asc" }, { id: "asc" }],
      });
    });
  }

  // ── Today ─────────────────────────────────────────────────────────────────

  listDueTasksForToday(userId, { day }) {
    return this.db.task.findMany({
      where: {
        completedAt: null,
        dueDate: { not: null, lte: day },
        goal: { userId, archivedAt: null },
      },
      include: {
        goal: { select: { id: true, title: true } },
        milestone: { select: { id: true, title: true } },
      },
      orderBy: [{ dueDate: "asc" }, { createdAt: "asc" }, { id: "asc" }],
    });
  }

  countActiveGoalMilestones(userId, { completed } = {}) {
    const where = { goal: { userId, archivedAt: null } };
    if (completed === true) where.completedAt = { not: null };
    else if (completed === false) where.completedAt = null;
    return this.db.milestone.count({ where });
  }

  listOverdueMilestonesForUser(userId, { day, take }) {
    return this._listDatedIncompleteMilestones(
      { goal: { userId, archivedAt: null }, completedAt: null, dueDate: { lt: day } },
      take,
    );
  }

  listMilestonesDueOnForUser(userId, { day, take }) {
    return this._listDatedIncompleteMilestones(
      { goal: { userId, archivedAt: null }, completedAt: null, dueDate: day },
      take,
    );
  }

  listUpcomingMilestonesForUser(userId, { day, take }) {
    return this._listDatedIncompleteMilestones(
      { goal: { userId, archivedAt: null }, completedAt: null, dueDate: { gt: day } },
      take,
    );
  }

  _listDatedIncompleteMilestones(where, take) {
    return this.db.milestone.findMany({
      where,
      include: { goal: { select: { id: true, title: true } } },
      orderBy: [{ dueDate: "asc" }, { id: "asc" }],
      take,
    });
  }

  // ── Tasks ─────────────────────────────────────────────────────────────────

  listTasksForGoal(
    userId,
    goalId,
    { milestoneId, status, due, today, skip = 0, take = 20 } = {},
  ) {
    const where = { goalId, goal: { userId, isDefault: false } };
    if (milestoneId !== undefined && milestoneId !== null) where.milestoneId = milestoneId;
    if (status === "open") where.completedAt = null;
    else if (status === "completed") where.completedAt = { not: null };
    if (due === "overdue") where.dueDate = { not: null, lt: today };
    else if (due === "due_today") where.dueDate = today;
    else if (due === "upcoming") where.dueDate = { not: null, gt: today };
    else if (due === "none") where.dueDate = null;

    return this.db.task.findMany({
      where,
      orderBy: TASK_ORDER,
      skip,
      take,
    });
  }

  findTaskForUser(userId, taskId) {
    return this.db.task.findFirst({
      where: { id: taskId, goal: { userId, isDefault: false } },
    });
  }

  createTask({ goalId, milestoneId, title, dueDate }) {
    return this.db.task.create({
      data: { goalId, milestoneId, title, dueDate },
    });
  }

  updateTask(taskId, data) {
    return this.db.task.update({ where: { id: taskId }, data });
  }

  deleteTask(taskId) {
    return this.db.task.delete({ where: { id: taskId } });
  }
}

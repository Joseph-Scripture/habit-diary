const GOAL_SELECT = {
  id: true,
  year: true,
  title: true,
  description: true,
  archivedAt: true,
};

const MILESTONE_SELECT = {
  id: true,
  title: true,
  description: true,
  dueDate: true,
  position: true,
  completedAt: true,
};

const HABIT_INCLUDE = {
  goal: { select: GOAL_SELECT },
  milestone: { select: MILESTONE_SELECT },
  months: { orderBy: { month: "asc" } },
};

const LIST_INCLUDE = {
  ...HABIT_INCLUDE,
  // Current schedule only: newest effective_from first, one row.
  schedules: { orderBy: { effectiveFrom: "desc" }, take: 1 },
};

const DETAIL_INCLUDE = {
  ...HABIT_INCLUDE,
  schedules: { orderBy: { effectiveFrom: "desc" } },
};

export class HabitRepository {
  constructor(db) {
    this.db = db;
  }

  findGoalForUser(userId, goalId) {
    return this.db.goal.findFirst({
      where: { id: goalId, userId },
      select: { ...GOAL_SELECT, archivedAt: true },
    });
  }

  findMilestoneForUser(userId, goalId, milestoneId) {
    return this.db.milestone.findFirst({
      where: { id: milestoneId, goalId, goal: { userId } },
      select: { id: true, goalId: true },
    });
  }

  findActiveDefaultGoal(userId, year) {
    return this.db.goal.findFirst({
      where: { userId, year, isDefault: true, archivedAt: null },
      orderBy: { id: "asc" },
      select: GOAL_SELECT,
    });
  }

  listHabitsForUser(userId, { includeArchived = false } = {}) {
    const goalFilter = includeArchived ? { userId } : { userId, archivedAt: null };
    const habitFilter = includeArchived ? {} : { archivedAt: null };

    return this.db.habit.findMany({
      where: { ...habitFilter, goal: goalFilter },
      include: LIST_INCLUDE,
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    });
  }

  findHabitForUser(userId, habitId) {
    return this.db.habit.findFirst({
      where: { id: habitId, goal: { userId } },
      include: DETAIL_INCLUDE,
    });
  }

  // Resolve/create the hidden default goal and write the habit, first schedule
  // and monthly plan in one transaction.
  createHabit({ userId, year, goalId, defaultGoalTitle, milestoneId, title, schedule, months }) {
    return this.db.$transaction(async (tx) => {
      let resolvedGoalId = goalId;

      if (!resolvedGoalId) {
        const existing = await tx.goal.findFirst({
          where: { userId, year, isDefault: true, archivedAt: null },
          orderBy: { id: "asc" },
          select: { id: true },
        });
        if (existing) {
          resolvedGoalId = existing.id;
        } else {
          const goal = await tx.goal.create({
            data: { userId, year, title: defaultGoalTitle, isDefault: true },
            select: { id: true },
          });
          resolvedGoalId = goal.id;
        }
      }

      return tx.habit.create({
        data: {
          goalId: resolvedGoalId,
          milestoneId: milestoneId ?? null,
          title,
          schedules: { create: schedule },
          months: { create: months },
        },
        include: DETAIL_INCLUDE,
      });
    });
  }

  updateHabit(habitId, data) {
    return this.db.habit.update({
      where: { id: habitId },
      data,
      include: DETAIL_INCLUDE,
    });
  }

  deleteHabit(habitId) {
    return this.db.habit.delete({ where: { id: habitId } });
  }

  updateHabitMonth(monthId, data) {
    return this.db.habitMonth.update({ where: { id: monthId }, data });
  }
}

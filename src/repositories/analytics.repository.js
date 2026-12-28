import { dateOnlyToDate } from "../lib/date-only.js";

const GOAL_SELECT = {
  id: true,
  year: true,
  title: true,
  isDefault: true,
  archivedAt: true,
  createdAt: true,
};

export class AnalyticsRepository {
  constructor(db) {
    this.db = db;
  }

  async findInsightsData(userId, { fromDay, toDay }) {
    const [goals, journalEntries] = await Promise.all([
      this.db.goal.findMany({
        where: { userId },
        orderBy: [{ year: "asc" }, { createdAt: "asc" }, { id: "asc" }],
        include: {
          milestones: {
            orderBy: [{ position: "asc" }, { id: "asc" }],
            select: { id: true, completedAt: true, dueDate: true },
          },
          tasks: {
            orderBy: [{ createdAt: "asc" }, { id: "asc" }],
            select: { id: true, completedAt: true, dueDate: true },
          },
          habits: {
            orderBy: [{ createdAt: "asc" }, { id: "asc" }],
            select: {
              id: true,
              title: true,
              archivedAt: true,
              createdAt: true,
              schedules: {
                orderBy: { effectiveFrom: "asc" },
                select: {
                  effectiveFrom: true,
                  timesPerWeek: true,
                  unit: true,
                  targetAmount: true,
                  skipsPerMonth: true,
                  paused: true,
                },
              },
              checkIns: {
                orderBy: { day: "asc" },
                select: { day: true, status: true, amount: true },
              },
            },
          },
        },
      }),
      this.db.journalEntry.findMany({
        where: {
          userId,
          day: { gte: dateOnlyToDate(fromDay), lte: dateOnlyToDate(toDay) },
        },
        orderBy: { day: "asc" },
        select: { day: true },
      }),
    ]);

    return {
      goals: goals.map((goal) => ({
        ...goal,
        habits: goal.habits.map((habit) => ({ ...habit, goal: { archivedAt: goal.archivedAt } })),
      })),
      journalEntries,
    };
  }
}

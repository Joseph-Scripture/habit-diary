export class ExportRepository {
  constructor(db) {
    this.db = db;
  }

  async findUserContent(userId) {
    const [goals, journalEntries, notificationPreferences] = await Promise.all([
      this.db.goal.findMany({
        where: { userId },
        orderBy: [{ year: "asc" }, { id: "asc" }],
        include: {
          milestones: { orderBy: [{ position: "asc" }, { id: "asc" }] },
          tasks: { orderBy: [{ createdAt: "asc" }, { id: "asc" }] },
          habits: {
            orderBy: [{ createdAt: "asc" }, { id: "asc" }],
            include: {
              schedules: { orderBy: { effectiveFrom: "asc" } },
              months: { orderBy: { month: "asc" } },
              checkIns: { orderBy: { day: "asc" } },
            },
          },
        },
      }),
      this.db.journalEntry.findMany({
        where: { userId },
        orderBy: { day: "asc" },
      }),
      this.db.notificationPreference.findUnique({ where: { userId } }),
    ]);

    return { goals, journalEntries, notificationPreferences };
  }
}

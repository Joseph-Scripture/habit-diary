const JOURNAL_DAY_ORDER = [{ day: "asc" }];

export class JournalRepository {
  constructor(db) {
    this.db = db;
  }

  findEntryForUser(userId, day) {
    return this.db.journalEntry.findUnique({
      where: { userId_day: { userId, day } },
    });
  }

  listEntriesForMonth(userId, { monthStart, nextMonthStart }) {
    return this.db.journalEntry.findMany({
      where: { userId, day: { gte: monthStart, lt: nextMonthStart } },
      select: { day: true, updatedAt: true },
      orderBy: JOURNAL_DAY_ORDER,
    });
  }

  upsertEntry(userId, day, body) {
    return this.db.journalEntry.upsert({
      where: { userId_day: { userId, day } },
      create: { userId, day, body },
      update: { body },
    });
  }

  deleteEntry(userId, day) {
    return this.db.journalEntry.delete({
      where: { userId_day: { userId, day } },
    });
  }
}

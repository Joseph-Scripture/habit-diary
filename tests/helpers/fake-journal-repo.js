// In-memory stand-in for JournalRepository (no PostgreSQL needed for tests).
export class FakeJournalRepo {
  constructor() {
    this.entries = new Map(); // `${userId}|YYYY-MM-DD` -> entry row
  }

  _dayKey(day) {
    return (day instanceof Date ? day.toISOString() : String(day)).slice(0, 10);
  }

  _key(userId, day) {
    return `${userId}|${this._dayKey(day)}`;
  }

  seedEntry(userId, day, body, { createdAt, updatedAt } = {}) {
    const now = new Date();
    const entry = {
      userId,
      day: new Date(`${this._dayKey(day)}T00:00:00.000Z`),
      body,
      createdAt: createdAt ?? now,
      updatedAt: updatedAt ?? createdAt ?? now,
    };
    this.entries.set(this._key(userId, day), entry);
    return { ...entry };
  }

  async findEntryForUser(userId, day) {
    const entry = this.entries.get(this._key(userId, day));
    return entry ? { ...entry } : null;
  }

  async listEntriesForMonth(userId, { monthStart, nextMonthStart }) {
    const start = this._dayKey(monthStart);
    const end = this._dayKey(nextMonthStart);
    return [...this.entries.values()]
      .filter((entry) => entry.userId === userId)
      .filter((entry) => {
        const key = this._dayKey(entry.day);
        return key >= start && key < end;
      })
      .sort((a, b) => this._dayKey(a.day).localeCompare(this._dayKey(b.day)))
      .map((entry) => ({ day: entry.day, updatedAt: entry.updatedAt }));
  }

  async upsertEntry(userId, day, body) {
    const key = this._key(userId, day);
    const existing = this.entries.get(key);
    const now = new Date();
    if (existing) {
      existing.body = body;
      existing.updatedAt = now;
      return { ...existing };
    }
    const entry = {
      userId,
      day: new Date(`${this._dayKey(day)}T00:00:00.000Z`),
      body,
      createdAt: now,
      updatedAt: now,
    };
    this.entries.set(key, entry);
    return { ...entry };
  }

  async deleteEntry(userId, day) {
    const key = this._key(userId, day);
    if (!this.entries.has(key)) {
      const err = new Error("Record not found");
      err.code = "P2025";
      throw err;
    }
    this.entries.delete(key);
    return { userId, day };
  }
}

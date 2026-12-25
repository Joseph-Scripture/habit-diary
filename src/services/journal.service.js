import { AppError } from "../lib/app-error.js";
import { appDay } from "../lib/diary-day.js";
import { isValidDateOnly, dateOnlyToDate, toDateOnly, addMonths } from "../lib/date-only.js";
import { fieldError, codeError, notFound } from "../lib/input-rules.js";

export const MAX_JOURNAL_BODY_LENGTH = 20_000;

export function serializeJournalEntry(entry) {
  if (!entry) return null;
  return {
    day: toDateOnly(entry.day),
    body: entry.body,
    createdAt: entry.createdAt,
    updatedAt: entry.updatedAt,
  };
}

function normalizeMonth(month) {
  if (!/^\d{4}-\d{2}$/.test(month) || !isValidDateOnly(`${month}-01`)) {
    throw fieldError("month", "month must be a valid calendar month in YYYY-MM format.");
  }
  return month;
}

function normalizeBody(value) {
  if (typeof value !== "string") {
    throw fieldError("body", "Body must be a string.");
  }
  if (value.length > MAX_JOURNAL_BODY_LENGTH) {
    throw fieldError("body", `Body must be at most ${MAX_JOURNAL_BODY_LENGTH} characters.`);
  }
  return value;
}

export class JournalService {
  constructor(journalRepo, authRepo, { now = () => new Date() } = {}) {
    this.journalRepo = journalRepo;
    this.authRepo = authRepo;
    this.now = now;
  }

  async _currentDay(userId) {
    const user = await this.authRepo.findUserById(userId);
    if (!user) throw notFound("User not found.");
    return appDay(this.now(), user.timezone);
  }

  async _resolveDay(userId, dayInput) {
    const today = await this._currentDay(userId);
    const day = dayInput === undefined || dayInput === null || dayInput === "" ? today : dayInput;
    if (!isValidDateOnly(day)) {
      throw fieldError("day", "day must be a valid date in YYYY-MM-DD format.");
    }
    if (day > today) {
      throw codeError(422, "journal_day_in_future", "Journal entries cannot be future-dated.");
    }
    return day;
  }

  async getEntry(userId, dayInput) {
    const day = await this._resolveDay(userId, dayInput);
    const entry = await this.journalRepo.findEntryForUser(userId, dateOnlyToDate(day));
    return serializeJournalEntry(entry);
  }

  async listMonth(userId, monthInput) {
    const today = await this._currentDay(userId);
    const month = monthInput === undefined || monthInput === null || monthInput === ""
      ? today.slice(0, 7)
      : normalizeMonth(monthInput);
    const monthStart = `${month}-01`;
    const rows = await this.journalRepo.listEntriesForMonth(userId, {
      monthStart: dateOnlyToDate(monthStart),
      nextMonthStart: dateOnlyToDate(addMonths(monthStart, 1)),
    });
    return {
      month,
      entries: rows.map((row) => ({
        day: toDateOnly(row.day),
        updatedAt: row.updatedAt,
      })),
    };
  }

  async saveEntry(userId, dayInput, bodyInput) {
    const day = await this._resolveDay(userId, dayInput);
    const body = normalizeBody(bodyInput);
    const dayDate = dateOnlyToDate(day);

    // FR-JRN-01: an empty or whitespace-only body deletes the entry.
    if (body.trim() === "") {
      const existing = await this.journalRepo.findEntryForUser(userId, dayDate);
      if (existing) await this.journalRepo.deleteEntry(userId, dayDate);
      return null;
    }

    const saved = await this.journalRepo.upsertEntry(userId, dayDate, body);
    return serializeJournalEntry(saved);
  }

  async deleteEntry(userId, dayInput) {
    const day = await this._resolveDay(userId, dayInput);
    const dayDate = dateOnlyToDate(day);
    const existing = await this.journalRepo.findEntryForUser(userId, dayDate);
    if (!existing) throw notFound("Journal entry not found.");
    await this.journalRepo.deleteEntry(userId, dayDate);
    return { message: "Journal entry deleted." };
  }
}

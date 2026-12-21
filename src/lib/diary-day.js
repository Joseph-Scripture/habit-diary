const ROLLOVER_HOURS = 3;

const formatterCache = new Map();

function getFormatter(timeZone) {
  let formatter = formatterCache.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("en-GB", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
    });
    if (formatterCache.size >= 1000) formatterCache.clear();
    formatterCache.set(timeZone, formatter);
  }
  return formatter;
}

/**
 * Diary day for an instant in the user's IANA timezone, matching PostgreSQL
 * `app_day(tz) = ((now() AT TIME ZONE tz) - interval '3 hours')::date`.
 * Returns a calendar date as `YYYY-MM-DD`.
 */
export function appDay(instant = new Date(), timeZone = "Africa/Douala") {
  const date = instant instanceof Date ? instant : new Date(instant);
  if (Number.isNaN(date.getTime())) {
    throw new RangeError("Invalid instant for diary day calculation.");
  }

  // Throws RangeError for unknown/invalid IANA timezones.
  const formatter = getFormatter(timeZone);
  const parts = {};
  for (const part of formatter.formatToParts(date)) {
    if (part.type !== "literal") parts[part.type] = Number(part.value);
  }

  // Treat the local wall-clock reading as UTC, subtract 3 hours (03:00 rollover),
  // then read the calendar date. Stored dates are never rewritten.
  const wallClockAsUtc = Date.UTC(
    parts.year,
    parts.month - 1,
    parts.day,
    parts.hour,
    parts.minute,
    parts.second,
  );
  const shifted = new Date(wallClockAsUtc - ROLLOVER_HOURS * 60 * 60 * 1000);
  return shifted.toISOString().slice(0, 10);
}

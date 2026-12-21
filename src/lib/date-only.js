// Calendar-date helpers for date-only columns (PostgreSQL `date`).
// Dates are represented as `YYYY-MM-DD` strings in API payloads and converted
// to UTC-midnight Date objects only when talking to Prisma.

export function isValidDateOnly(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

export function dateOnlyToDate(value) {
  return new Date(`${value}T00:00:00.000Z`);
}

export function toDateOnly(value) {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  return String(value).slice(0, 10);
}

export function monthStartOf(dateOnly) {
  return `${dateOnly.slice(0, 7)}-01`;
}

export function addMonths(dateOnly, count) {
  const year = Number(dateOnly.slice(0, 4));
  const monthIndex = Number(dateOnly.slice(5, 7)) - 1 + count;
  const date = new Date(Date.UTC(year, monthIndex, 1));
  return date.toISOString().slice(0, 10);
}

export function addDays(dateOnly, days) {
  const date = dateOnlyToDate(dateOnly);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

export function lastDayOfMonth(dateOnly) {
  return addDays(addMonths(monthStartOf(dateOnly), 1), -1);
}

export function daysBetween(fromDateOnly, toDateOnly) {
  return Math.round(
    (dateOnlyToDate(toDateOnly).getTime() - dateOnlyToDate(fromDateOnly).getTime()) / 86_400_000,
  );
}

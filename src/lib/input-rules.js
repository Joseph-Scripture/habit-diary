import { AppError } from "./app-error.js";
import { isValidDateOnly, dateOnlyToDate } from "./date-only.js";

export const MAX_TITLE_LENGTH = 200;
export const MAX_DESCRIPTION_LENGTH = 2000;

export const fieldError = (field, message) =>
  new AppError({
    statusCode: 422,
    code: "validation_error",
    message: "The request contains invalid data.",
    details: { fieldErrors: { [field]: [message] } },
  });

export const codeError = (statusCode, code, message, details) =>
  new AppError({ statusCode, code, message, ...(details ? { details } : {}) });

export const notFound = (message) =>
  new AppError({ statusCode: 404, code: "not_found", message });

export const hasOwn = (object, key) =>
  object !== null && typeof object === "object" && Object.prototype.hasOwnProperty.call(object, key);

export function normalizeTitle(value, field = "title") {
  if (value === undefined || value === null) {
    throw fieldError(field, "Title is required.");
  }
  if (typeof value !== "string") throw fieldError(field, "Title must be a string.");
  const title = value.trim();
  if (title.length < 1 || title.length > MAX_TITLE_LENGTH) {
    throw fieldError(field, `Title must be between 1 and ${MAX_TITLE_LENGTH} characters.`);
  }
  return title;
}

// Blank or null clears an optional description; returns null rather than "".
export function normalizeDescription(value, field = "description") {
  if (value === null || value === undefined) return null;
  if (typeof value !== "string") throw fieldError(field, "Description must be a string.");
  const description = value.trim();
  if (description.length > MAX_DESCRIPTION_LENGTH) {
    throw fieldError(field, `Description must be at most ${MAX_DESCRIPTION_LENGTH} characters.`);
  }
  return description === "" ? null : description;
}

export function normalizeNullableDateOnly(value, field) {
  if (value === null || value === undefined) return null;
  if (!isValidDateOnly(value)) {
    throw fieldError(field, `${field} must be a valid date in YYYY-MM-DD format.`);
  }
  return dateOnlyToDate(value);
}

export function normalizeYear(value, field = "year") {
  if (value === null || value === undefined) {
    throw fieldError(field, "year is required.");
  }
  if (typeof value !== "number" || !Number.isInteger(value) || value < 2026 || value > 2100) {
    throw fieldError(field, "year must be an integer between 2026 and 2100.");
  }
  return value;
}

export function normalizeBoolean(value, field, label = field) {
  if (typeof value !== "boolean") {
    throw fieldError(field, `${label} must be a boolean.`);
  }
  return value;
}

export function normalizePosition(value, field = "position") {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0) {
    throw fieldError(field, "position must be a non-negative integer.");
  }
  return value;
}

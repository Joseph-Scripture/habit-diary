import { body, param, query, validationResult } from "express-validator";
import { AppError } from "../lib/app-error.js";
import { PASSWORD_MIN_LENGTH, PASSWORD_MAX_LENGTH } from "../lib/password-policy.js";

function handleValidationErrors(req, res, next) {
  const result = validationResult(req);
  if (result.isEmpty()) return next();

  const fieldErrors = {};
  for (const error of result.array()) {
    const field = error.path || error.param || "request";
    if (!fieldErrors[field]) fieldErrors[field] = [];
    fieldErrors[field].push(error.msg);
  }

  return next(new AppError({
    statusCode: 422,
    code: "validation_error",
    message: "The request contains invalid data.",
    details: { fieldErrors },
  }));
}

/**
 * Validate (and sanitize) request fields with express-validator chains.
 * Sanitizers run in-place, so handlers only ever see trimmed/lowercased data.
 */
export function validate(...chains) {
  return [...chains, handleValidationErrors];
}

// ── Shared field rules ──────────────────────────────────────────────────────

const email = () =>
  body("email")
    .exists({ values: "falsy" }).withMessage("Email is required.").bail()
    .isString().withMessage("Email must be a string.").bail()
    .trim()
    .toLowerCase()
    .isLength({ max: 254 }).withMessage("Email must be at most 254 characters.").bail()
    .isEmail().withMessage("Must be a valid email address.");

const existingPassword = () =>
  body("password")
    .exists({ values: "falsy" }).withMessage("Password is required.").bail()
    .isString().withMessage("Password must be a string.").bail()
    .isLength({ max: PASSWORD_MAX_LENGTH }).withMessage(`Password must be at most ${PASSWORD_MAX_LENGTH} characters.`);

const newPassword = () =>
  body("password")
    .exists({ values: "falsy" }).withMessage("Password is required.").bail()
    .isString().withMessage("Password must be a string.").bail()
    .isLength({ min: PASSWORD_MIN_LENGTH, max: PASSWORD_MAX_LENGTH })
      .withMessage(`Password must be between ${PASSWORD_MIN_LENGTH} and ${PASSWORD_MAX_LENGTH} characters.`)
    .matches(/[a-z]/).withMessage("Password must contain a lowercase letter.")
    .matches(/[A-Z]/).withMessage("Password must contain an uppercase letter.")
    .matches(/[0-9]/).withMessage("Password must contain a number.")
    .matches(/[^A-Za-z0-9\s]/).withMessage("Password must contain a special character.");

// ── Route rule sets ─────────────────────────────────────────────────────────

export const registerRules = [
  email(),
  newPassword(),
  body("name")
    .optional({ values: "null" })
    .isString().withMessage("Name must be a string.").bail()
    .trim()
    .isLength({ max: 100 }).withMessage("Name must be at most 100 characters.")
    .customSanitizer((value) => (value === "" ? undefined : value)),
];

export const loginRules = [email(), existingPassword()];

export const forgotPasswordRules = [email()];

export const resetPasswordRules = [
  body("token")
    .exists({ values: "falsy" }).withMessage("Token is required.").bail()
    .isString().withMessage("Token must be a string.").bail()
    .trim()
    .isLength({ min: 1, max: 256 }).withMessage("Token is invalid."),
  newPassword(),
];

export const deleteAccountRules = [existingPassword()];

export const updateProfileRules = [
  body("name")
    .optional({ values: "null" })
    .isString().withMessage("Name must be a string.").bail()
    .trim()
    .isLength({ max: 100 }).withMessage("Name must be at most 100 characters.")
    .customSanitizer((value) => (value === "" ? null : value)),
  body("timezone")
    .optional()
    .isString().withMessage("Timezone must be a string.").bail()
    .trim()
    .isLength({ min: 1, max: 100 }).withMessage("Timezone must be between 1 and 100 characters."),
  body("locale")
    .optional()
    .isString().withMessage("Locale must be a string.").bail()
    .trim()
    .toLowerCase()
    .isIn(["en", "fr"]).withMessage("Locale must be one of: en, fr."),
  (req, _res, next) => {
    const body = req.body || {};
    if (body.name === undefined && body.timezone === undefined && body.locale === undefined) {
      return next(new AppError({
        statusCode: 422,
        code: "validation_error",
        message: "The request contains invalid data.",
        details: {
          fieldErrors: { request: ["At least one of name, timezone, or locale must be provided."] },
        },
      }));
    }
    return next();
  },
];

// ── Habits & monthly plans ──────────────────────────────────────────────────

const habitIdParam = () =>
  param("id")
    .isInt({ min: 1 }).withMessage("Habit id must be a positive integer.").bail()
    .toInt();

const positiveIntParam = (name, message) =>
  param(name)
    .isInt({ min: 1 }).withMessage(message).bail()
    .toInt();

export const listHabitsRules = [
  query("includeArchived")
    .optional()
    .isIn(["true", "false"]).withMessage("includeArchived must be true or false."),
];

export const createHabitRules = [
  body("title")
    .exists({ values: "falsy" }).withMessage("Title is required.").bail()
    .isString().withMessage("Title must be a string.").bail()
    .trim()
    .isLength({ min: 1, max: 200 }).withMessage("Title must be between 1 and 200 characters."),
  body("goalId")
    .optional({ values: "null" })
    .isInt({ min: 1 }).withMessage("goalId must be a positive integer.").bail()
    .toInt(),
  body("milestoneId")
    .optional({ values: "null" })
    .isInt({ min: 1 }).withMessage("milestoneId must be a positive integer.").bail()
    .toInt(),
  body("schedule")
    .optional()
    .isObject().withMessage("Schedule must be an object."),
  body("schedule.effectiveFrom")
    .optional()
    .matches(/^\d{4}-\d{2}-\d{2}$/)
    .withMessage("effectiveFrom must be a date in YYYY-MM-DD format."),
  body("schedule.timesPerWeek")
    .optional()
    .isInt({ min: 1, max: 7 }).withMessage("timesPerWeek must be an integer between 1 and 7.").bail()
    .toInt(),
  body("schedule.skipsPerMonth")
    .optional()
    .isInt({ min: 0, max: 31 }).withMessage("skipsPerMonth must be an integer between 0 and 31.").bail()
    .toInt(),
  body("schedule.paused")
    .optional()
    .isBoolean().withMessage("paused must be a boolean.").bail()
    .toBoolean(),
  body("schedule.unit")
    .optional({ values: "null" })
    .isString().withMessage("Unit must be a string.").bail()
    .trim()
    .isLength({ max: 40 }).withMessage("Unit must be at most 40 characters."),
  body("schedule.targetAmount")
    .optional({ values: "null" })
    .custom((value) => typeof value === "number" || typeof value === "string")
    .withMessage("Target amount must be a number.").bail()
    .custom((value) => {
      const amount = Number(String(value).trim());
      return Number.isFinite(amount) && amount > 0;
    }).withMessage("Target amount must be greater than 0.").bail()
    .custom((value) => /^\d+(\.\d{1,2})?$/.test(String(value).trim()))
    .withMessage("Target amount must have at most 2 decimal places.").bail()
    .custom((value) => Number(String(value).trim()) <= 9999999999.99)
    .withMessage("Target amount is too large.").bail()
    .toFloat(),
  body("months")
    .exists({ values: "null" }).withMessage("Months are required.").bail()
    .isArray({ min: 1, max: 12 }).withMessage("Months must contain between 1 and 12 entries.").bail(),
  body("months.*")
    .isObject().withMessage("Each month must be an object."),
  body("months.*.description")
    .exists({ values: "null" }).withMessage("Description is required.").bail()
    .isString().withMessage("Description must be a string.").bail()
    .trim()
    .isLength({ min: 1, max: 2000 }).withMessage("Description must be between 1 and 2000 characters."),
];

export const getHabitRules = [habitIdParam()];

export const updateHabitRules = [
  habitIdParam(),
  body("title")
    .optional()
    .isString().withMessage("Title must be a string.").bail()
    .trim()
    .isLength({ min: 1, max: 200 }).withMessage("Title must be between 1 and 200 characters."),
  body("archived")
    .optional()
    .isBoolean().withMessage("archived must be a boolean.").bail()
    .toBoolean(),
  (req, _res, next) => {
    const body = req.body || {};
    if (body.title === undefined && body.archived === undefined) {
      return next(new AppError({
        statusCode: 422,
        code: "validation_error",
        message: "The request contains invalid data.",
        details: {
          fieldErrors: { request: ["At least one of title or archived must be provided."] },
        },
      }));
    }
    return next();
  },
];

export const deleteHabitRules = [habitIdParam()];

export const updateHabitMonthRules = [
  positiveIntParam("habitId", "Habit id must be a positive integer."),
  positiveIntParam("monthId", "Month id must be a positive integer."),
  body("description")
    .optional()
    .isString().withMessage("Description must be a string.").bail()
    .trim()
    .isLength({ min: 1, max: 2000 }).withMessage("Description must be between 1 and 2000 characters."),
  body("completed")
    .optional()
    .isBoolean().withMessage("completed must be a boolean.").bail()
    .toBoolean(),
  (req, _res, next) => {
    const body = req.body || {};
    if (body.description === undefined && body.completed === undefined) {
      return next(new AppError({
        statusCode: 422,
        code: "validation_error",
        message: "The request contains invalid data.",
        details: {
          fieldErrors: { request: ["At least one of description or completed must be provided."] },
        },
      }));
    }
    return next();
  },
];

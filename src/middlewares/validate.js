import { body, param, query, validationResult } from "express-validator";
import { AppError } from "../lib/app-error.js";
import { PASSWORD_MIN_LENGTH, PASSWORD_MAX_LENGTH } from "../lib/password-policy.js";
import { isValidDateOnly } from "../lib/date-only.js";
import { AI_KINDS } from "../lib/ai/schemas.js";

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

const DATE_ONLY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

const dateOnlyParam = (name) =>
  param(name)
    .isString().withMessage(`${name} must be a string.`).bail()
    .matches(DATE_ONLY_PATTERN).withMessage(`${name} must be a date in YYYY-MM-DD format.`).bail()
    .custom((value) => isValidDateOnly(value))
    .withMessage(`${name} must be a valid calendar date in YYYY-MM-DD format.`);

const optionalDateOnlyQuery = (name) =>
  query(name)
    .optional({ values: "falsy" })
    .isString().withMessage(`${name} must be a string.`).bail()
    .matches(DATE_ONLY_PATTERN).withMessage(`${name} must be a date in YYYY-MM-DD format.`).bail()
    .custom((value) => isValidDateOnly(value))
    .withMessage(`${name} must be a valid calendar date in YYYY-MM-DD format.`);

const optionalDateOnlyBody = (name) =>
  body(name)
    .optional({ values: "null" })
    .isString().withMessage(`${name} must be a string.`).bail()
    .matches(DATE_ONLY_PATTERN).withMessage(`${name} must be a date in YYYY-MM-DD format.`).bail()
    .custom((value) => isValidDateOnly(value))
    .withMessage(`${name} must be a valid calendar date in YYYY-MM-DD format.`);

// Schedule fields shared by new-version and today-correction bodies.
const scheduleVersionFieldRules = () => [
  body("timesPerWeek")
    .optional()
    .isInt({ min: 1, max: 7 }).withMessage("timesPerWeek must be an integer between 1 and 7.").bail()
    .toInt(),
  body("skipsPerMonth")
    .optional()
    .isInt({ min: 0, max: 31 }).withMessage("skipsPerMonth must be an integer between 0 and 31.").bail()
    .toInt(),
  body("paused")
    .optional()
    .isBoolean().withMessage("paused must be a boolean.").bail()
    .toBoolean(),
  body("unit")
    .optional({ values: "null" })
    .isString().withMessage("Unit must be a string.").bail()
    .trim()
    .isLength({ max: 40 }).withMessage("Unit must be at most 40 characters."),
  body("targetAmount")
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
];

const hasAnyScheduleField = (body) =>
  ["timesPerWeek", "unit", "targetAmount", "skipsPerMonth", "paused"].some(
    (key) => body[key] !== undefined,
  );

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

// ── Schedule versions ──────────────────────────────────────────────────────

export const listSchedulesRules = [habitIdParam()];

export const addScheduleVersionRules = [
  habitIdParam(),
  body("effectiveFrom")
    .optional()
    .isString().withMessage("effectiveFrom must be a string.").bail()
    .matches(DATE_ONLY_PATTERN).withMessage("effectiveFrom must be a date in YYYY-MM-DD format.").bail()
    .custom((value) => isValidDateOnly(value))
    .withMessage("effectiveFrom must be a valid calendar date in YYYY-MM-DD format."),
  ...scheduleVersionFieldRules(),
];

export const getEffectiveScheduleRules = [
  habitIdParam(),
  optionalDateOnlyQuery("day"),
];

export const updateTodayScheduleRules = [
  habitIdParam(),
  dateOnlyParam("effectiveFrom"),
  ...scheduleVersionFieldRules(),
  (req, _res, next) => {
    if (!hasAnyScheduleField(req.body || {})) {
      return next(new AppError({
        statusCode: 422,
        code: "validation_error",
        message: "The request contains invalid data.",
        details: {
          fieldErrors: {
            request: ["At least one schedule field (timesPerWeek, unit, targetAmount, skipsPerMonth, paused) must be provided."],
          },
        },
      }));
    }
    return next();
  },
];

// ── Check-ins ──────────────────────────────────────────────────────────────

const checkInStatusRule = () =>
  body("status")
    .exists({ values: "falsy" }).withMessage("status is required.").bail()
    .isString().withMessage("status must be a string.").bail()
    .isIn(["done", "skipped"]).withMessage("status must be one of: done, skipped.");

const checkInAmountRule = () =>
  body("amount")
    .optional({ values: "null" })
    .custom((value) => typeof value === "number" || typeof value === "string")
    .withMessage("Amount must be a number.");

export const listCheckInsRules = [
  habitIdParam(),
  optionalDateOnlyQuery("from"),
  optionalDateOnlyQuery("to"),
];

export const getCheckInRules = [
  positiveIntParam("habitId", "Habit id must be a positive integer."),
  dateOnlyParam("day"),
];

export const upsertCheckInRules = [
  habitIdParam(),
  optionalDateOnlyBody("day"),
  checkInStatusRule(),
  checkInAmountRule(),
];

export const upsertCheckInByDayRules = [
  positiveIntParam("habitId", "Habit id must be a positive integer."),
  dateOnlyParam("day"),
  checkInStatusRule(),
  checkInAmountRule(),
];

export const deleteCheckInRules = [
  positiveIntParam("habitId", "Habit id must be a positive integer."),
  dateOnlyParam("day"),
];

// ── Habit progress and calendar ─────────────────────────────────────────────

const optionalMonthQuery = () =>
  query("month")
    .optional({ values: "falsy" })
    .isString().withMessage("month must be a string.").bail()
    .matches(/^\d{4}-\d{2}$/).withMessage("month must be in YYYY-MM format.").bail()
    .custom((value) => isValidDateOnly(`${value}-01`))
    .withMessage("month must be a valid calendar month in YYYY-MM format.");

export const getHabitProgressRules = [habitIdParam(), optionalMonthQuery()];

export const getHabitCalendarRules = [habitIdParam(), optionalMonthQuery()];

// ── Goals, milestones and tasks ────────────────────────────────────────────

const goalIdParam = () => positiveIntParam("goalId", "Goal id must be a positive integer.");

const resourceIdParam = (label) =>
  param("id")
    .isInt({ min: 1 }).withMessage(`${label} id must be a positive integer.`).bail()
    .toInt();

const atLeastOneBodyField = (fields, message) => (req, _res, next) => {
  const body = req.body || {};
  if (!fields.some((field) => body[field] !== undefined)) {
    return next(new AppError({
      statusCode: 422,
      code: "validation_error",
      message: "The request contains invalid data.",
      details: { fieldErrors: { request: [message] } },
    }));
  }
  return next();
};

const goalTitleRule = () =>
  body("title")
    .exists({ values: "falsy" }).withMessage("Title is required.").bail()
    .isString().withMessage("Title must be a string.").bail()
    .trim()
    .isLength({ min: 1, max: 200 }).withMessage("Title must be between 1 and 200 characters.");

const optionalTitleRule = () =>
  body("title")
    .optional()
    .isString().withMessage("Title must be a string.").bail()
    .trim()
    .isLength({ min: 1, max: 200 }).withMessage("Title must be between 1 and 200 characters.");

const descriptionRule = (optional) =>
  body("description")
    .optional({ values: "null" })
    .isString().withMessage("Description must be a string.").bail()
    .trim()
    .isLength({ max: 2000 }).withMessage("Description must be at most 2000 characters.");

const positionRule = (optional) => {
  let chain = body("position");
  if (optional) chain = chain.optional();
  return chain
    .isInt({ min: 0 }).withMessage("position must be a non-negative integer.").bail()
    .toInt();
};

const completedRule = () =>
  body("completed")
    .optional()
    .isBoolean().withMessage("completed must be a boolean.").bail()
    .toBoolean();

const milestoneIdBodyRule = () =>
  body("milestoneId")
    .optional({ values: "null" })
    .isInt({ min: 1 }).withMessage("milestoneId must be a positive integer.").bail()
    .toInt();

export const listGoalsRules = [
  query("year")
    .optional({ values: "falsy" })
    .isInt({ min: 2026, max: 2100 }).withMessage("year must be an integer between 2026 and 2100.").bail()
    .toInt(),
  query("archived")
    .optional({ values: "falsy" })
    .isIn(["true", "false"]).withMessage("archived must be true or false."),
];

export const createGoalRules = [
  goalTitleRule(),
  descriptionRule(false),
  body("year")
    .optional()
    .isInt({ min: 2026, max: 2100 }).withMessage("year must be an integer between 2026 and 2100.").bail()
    .toInt(),
];

export const getGoalRules = [resourceIdParam("Goal")];

export const updateGoalRules = [
  resourceIdParam("Goal"),
  optionalTitleRule(),
  descriptionRule(true),
  body("year")
    .optional()
    .isInt({ min: 2026, max: 2100 }).withMessage("year must be an integer between 2026 and 2100.").bail()
    .toInt(),
  body("archived")
    .optional()
    .isBoolean().withMessage("archived must be a boolean.").bail()
    .toBoolean(),
  atLeastOneBodyField(
    ["title", "description", "year", "archived"],
    "At least one of title, description, year or archived must be provided.",
  ),
];

export const deleteGoalRules = [resourceIdParam("Goal")];

export const listMilestonesRules = [goalIdParam()];

export const createMilestoneRules = [
  goalIdParam(),
  goalTitleRule(),
  descriptionRule(false),
  optionalDateOnlyBody("dueDate"),
  positionRule(true),
];

export const getMilestoneRules = [resourceIdParam("Milestone")];

export const updateMilestoneRules = [
  resourceIdParam("Milestone"),
  optionalTitleRule(),
  descriptionRule(true),
  optionalDateOnlyBody("dueDate"),
  positionRule(true),
  completedRule(),
  atLeastOneBodyField(
    ["title", "description", "dueDate", "position", "completed"],
    "At least one of title, description, dueDate, position or completed must be provided.",
  ),
];

export const deleteMilestoneRules = [resourceIdParam("Milestone")];

export const reorderMilestonesRules = [
  goalIdParam(),
  body("milestoneIds")
    .exists().withMessage("milestoneIds is required.").bail()
    .isArray().withMessage("milestoneIds must be an array.").bail(),
  body("milestoneIds.*")
    .isInt({ min: 1 }).withMessage("milestoneIds must contain positive integers.").bail()
    .toInt(),
];

export const listTasksRules = [
  goalIdParam(),
  query("milestoneId")
    .optional({ values: "falsy" })
    .isInt({ min: 1 }).withMessage("milestoneId must be a positive integer.").bail()
    .toInt(),
  query("status")
    .optional({ values: "falsy" })
    .isIn(["open", "completed"]).withMessage("status must be one of: open, completed."),
  query("due")
    .optional({ values: "falsy" })
    .isIn(["overdue", "due_today", "today", "upcoming", "none"])
    .withMessage("due must be one of: overdue, due_today, upcoming, none."),
];

export const createTaskRules = [
  goalIdParam(),
  goalTitleRule(),
  optionalDateOnlyBody("dueDate"),
  milestoneIdBodyRule(),
];

export const getTaskRules = [resourceIdParam("Task")];

export const updateTaskRules = [
  resourceIdParam("Task"),
  optionalTitleRule(),
  optionalDateOnlyBody("dueDate"),
  milestoneIdBodyRule(),
  completedRule(),
  atLeastOneBodyField(
    ["title", "dueDate", "milestoneId", "completed"],
    "At least one of title, dueDate, milestoneId or completed must be provided.",
  ),
];

export const deleteTaskRules = [resourceIdParam("Task")];

// ── Journal ────────────────────────────────────────────────────────────────

export const listJournalRules = [
  query("month")
    .optional({ values: "falsy" })
    .isString().withMessage("month must be a string.").bail()
    .matches(/^\d{4}-\d{2}$/).withMessage("month must be in YYYY-MM format.").bail()
    .custom((value) => isValidDateOnly(`${value}-01`))
    .withMessage("month must be a valid calendar month in YYYY-MM format."),
];

const journalBodyRule = () =>
  body("body")
    .exists().withMessage("Body is required.").bail()
    .isString().withMessage("Body must be a string.").bail()
    .isLength({ max: 20000 }).withMessage("Body must be at most 20000 characters.");

const journalDayParam = () => dateOnlyParam("day");

export const getJournalDayRules = [journalDayParam()];

export const saveJournalRules = [
  optionalDateOnlyBody("day"),
  journalBodyRule(),
];

export const saveJournalForDayRules = [
  journalDayParam(),
  journalBodyRule(),
];

export const deleteJournalDayRules = [journalDayParam()];

// ── Sessions, notifications, export and insights ─────────────────────────────

export const deleteSessionRules = [
  param("id")
    .isUUID().withMessage("Session id must be a valid UUID."),
];

export const pushSubscriptionIdRules = [
  param("id")
    .isUUID().withMessage("Subscription id must be a valid UUID."),
];

export const exportDataRules = [
  query("format")
    .optional({ values: "falsy" })
    .isIn(["json", "csv"]).withMessage("format must be one of: json, csv."),
];

export const getInsightsRules = [
  query("range")
    .optional({ values: "falsy" })
    .isIn(["30d", "90d", "12m"]).withMessage("range must be one of: 30d, 90d, 12m."),
];

// ── AI suggestions ─────────────────────────────────────────────────────────

export const suggestAiRules = [
  body("kind")
    .exists({ values: "falsy" }).withMessage("kind is required.").bail()
    .isString().withMessage("kind must be a string.").bail()
    .isIn(AI_KINDS).withMessage(`kind must be one of: ${AI_KINDS.join(", ")}.`),
  body("goalId")
    .exists({ values: "falsy" }).withMessage("goalId is required.").bail()
    .isInt({ min: 1 }).withMessage("goalId must be a positive integer.").bail()
    .toInt(),
  body("milestoneId")
    .optional({ values: "null" })
    .isInt({ min: 1 }).withMessage("milestoneId must be a positive integer.").bail()
    .toInt(),
  body("milestoneId")
    .if(body("kind").equals("break_down_milestone"))
    .exists({ values: "falsy" }).withMessage("milestoneId is required for break_down_milestone."),
];

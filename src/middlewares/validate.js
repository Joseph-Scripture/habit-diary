import { body, validationResult } from "express-validator";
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

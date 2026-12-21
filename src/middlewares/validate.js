import { body, query, validationResult } from "express-validator";
import { AppError } from "../lib/app-error.js";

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
    .isLength({ max: 72 }).withMessage("Password must be at most 72 characters.");

const newPassword = () =>
  body("password")
    .exists({ values: "falsy" }).withMessage("Password is required.").bail()
    .isString().withMessage("Password must be a string.").bail()
    .isLength({ min: 8, max: 72 }).withMessage("Password must be between 8 and 72 characters.");

const rawToken = (source) =>
  source("token")
    .exists({ values: "falsy" }).withMessage("Token is required.").bail()
    .isString().withMessage("Token must be a string.").bail()
    .trim()
    .isLength({ min: 1, max: 256 }).withMessage("Token is invalid.");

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

export const resendVerificationRules = [email()];

export const resetPasswordRules = [rawToken(body), newPassword()];

export const verifyEmailRules = [rawToken(query)];

export const deleteAccountRules = [existingPassword()];

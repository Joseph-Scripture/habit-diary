import { AppError } from "../lib/app-error.js";

const LOCALES = new Set(["en", "fr"]);
const NAME_MAX_LENGTH = 100;
const TIMEZONE_MAX_LENGTH = 100;

const fieldError = (field, message) =>
  new AppError({
    statusCode: 422,
    code: "validation_error",
    message: "The request contains invalid data.",
    details: { fieldErrors: { [field]: [message] } },
  });

function normalizeName(value) {
  if (value === null) return null;
  if (typeof value !== "string") throw fieldError("name", "Name must be a string.");
  const trimmed = value.trim();
  if (trimmed.length > NAME_MAX_LENGTH) {
    throw fieldError("name", `Name must be at most ${NAME_MAX_LENGTH} characters.`);
  }
  return trimmed === "" ? null : trimmed;
}

function normalizeTimezone(value) {
  if (typeof value !== "string") throw fieldError("timezone", "Timezone must be a string.");
  const trimmed = value.trim();
  if (trimmed.length < 1 || trimmed.length > TIMEZONE_MAX_LENGTH) {
    throw fieldError("timezone", `Timezone must be between 1 and ${TIMEZONE_MAX_LENGTH} characters.`);
  }
  return trimmed;
}

function normalizeLocale(value) {
  if (typeof value !== "string") throw fieldError("locale", "Locale must be a string.");
  const normalized = value.trim().toLowerCase();
  if (!LOCALES.has(normalized)) {
    throw fieldError("locale", "Locale must be one of: en, fr.");
  }
  return normalized;
}

export class ProfileService {
  constructor(authRepo) {
    this.authRepo = authRepo;
  }

  async getProfile(userId) {
    const user = await this.authRepo.findUserById(userId);
    if (!user) {
      throw new AppError({ statusCode: 404, code: "not_found", message: "Profile not found." });
    }
    return user;
  }

  async updateProfile(userId, changes = {}) {
    const data = {};

    if (changes.name !== undefined) data.name = normalizeName(changes.name);
    if (changes.timezone !== undefined) data.timezone = normalizeTimezone(changes.timezone);
    if (changes.locale !== undefined) data.locale = normalizeLocale(changes.locale);

    if (Object.keys(data).length === 0) {
      throw fieldError("request", "At least one of name, timezone, or locale must be provided.");
    }

    if (data.timezone !== undefined) {
      const valid = await this.authRepo.timezoneExists(data.timezone);
      if (!valid) {
        throw fieldError("timezone", "Invalid IANA timezone. Use a name such as Africa/Douala or Europe/Paris.");
      }
    }

    return this.authRepo.updateUser(userId, data);
  }
}

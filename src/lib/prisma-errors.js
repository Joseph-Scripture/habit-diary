import { Prisma } from "@prisma/client";
import { AppError } from "./app-error.js";

// PostgreSQL SQLSTATE -> safe client error.
const PG_ERRORS = {
  "23505": { statusCode: 409, code: "conflict", message: "A record with these values already exists." },
  "23503": { statusCode: 422, code: "invalid_reference", message: "A referenced record does not exist." },
  "23502": { statusCode: 422, code: "validation_error", message: "A required value is missing." },
  "23514": { statusCode: 422, code: "constraint_violation", message: "The request violates a data rule." },
  "22P02": { statusCode: 422, code: "validation_error", message: "A value has an invalid format." },
  "22001": { statusCode: 422, code: "validation_error", message: "A value is too long for its field." },
  "22003": { statusCode: 422, code: "validation_error", message: "A numeric value is out of range." },
  "40001": { statusCode: 503, code: "service_unavailable", message: "Database temporarily unavailable.", headers: { "Retry-After": "1" } },
  "40P01": { statusCode: 503, code: "service_unavailable", message: "Database temporarily unavailable.", headers: { "Retry-After": "1" } },
};

function fromPgCode(code, cause) {
  const mapped = PG_ERRORS[code];
  return mapped ? new AppError({ ...mapped, cause }) : null;
}

function extractDatabaseMessage(error) {
  const candidates = [
    error.meta?.driverAdapterError?.cause?.originalMessage,
    error.meta?.driverAdapterError?.cause?.message,
    error.meta?.database_error,
    error.cause?.originalMessage,
    error.cause?.message,
    error.originalMessage,
    error.message,
  ];
  return candidates.find((v) => typeof v === "string" && v.length > 0) || "";
}

/**
 * Translate the project's own database trigger/constraint RAISE messages into
 * stable domain errors. Deferred constraint triggers can surface as
 * DriverAdapterError without a SQLSTATE, so message matching is the only
 * reliable signal for those.
 */
function mapDatabaseRuleError(error) {
  const message = extractDatabaseMessage(error);

  if (/^check-in day .* is before the habit start date/.test(message)) {
    return new AppError({
      statusCode: 422,
      code: "checkin_before_start",
      message: "Check-in day cannot be before the habit start date.",
      cause: error,
    });
  }
  if (/^check-in day .* is in the future/.test(message)) {
    return new AppError({
      statusCode: 422,
      code: "checkin_in_future",
      message: "Check-in day cannot be in the future.",
      cause: error,
    });
  }
  if (
    /^amount must be NULL for a yes\/no habit/.test(message) ||
    /^a skipped check-in must not record an amount/.test(message)
  ) {
    return new AppError({
      statusCode: 422,
      code: "amount_not_allowed",
      message: "Amount is not allowed for this check-in.",
      cause: error,
    });
  }
  if (/^a done check-in for a measurable habit requires a positive amount/.test(message)) {
    return new AppError({
      statusCode: 422,
      code: "amount_required",
      message: "A positive amount is required for a done check-in on a measurable habit.",
      cause: error,
    });
  }
  const skipMatch = message.match(/^skip budget exhausted: (\d+) of (\d+) skips used in (\d{4}-\d{2})/);
  if (skipMatch) {
    const used = Number(skipMatch[1]);
    const limit = Number(skipMatch[2]);
    return new AppError({
      statusCode: 409,
      code: "skip_budget_exhausted",
      message: "Skip budget exhausted for this month.",
      details: {
        limit,
        used,
        remaining: 0,
        month: skipMatch[3],
      },
      cause: error,
    });
  }
  if (/^journal day .* is in the future/.test(message)) {
    return new AppError({
      statusCode: 422,
      code: "journal_day_in_future",
      message: "Journal entries cannot be future-dated.",
      cause: error,
    });
  }
  if (/^unit is immutable for the lifetime of a habit/.test(message)) {
    return new AppError({
      statusCode: 422,
      code: "unit_immutable",
      message: "A habit's unit cannot change across schedule versions.",
      cause: error,
    });
  }
  return null;
}

const unavailable = (cause, message = "Database temporarily unavailable.") => new AppError({
  statusCode: 503,
  code: "service_unavailable",
  message,
  headers: { "Retry-After": "5" },
  cause,
});

/**
 * Translate Prisma / driver errors caused by client input into safe AppErrors.
 * Anything not recognised returns null and becomes a generic 500.
 */
export function mapPrismaError(error) {
  if (!error || typeof error !== "object") return null;

  const ruleError = mapDatabaseRuleError(error);
  if (ruleError) return ruleError;

  if (error instanceof Prisma.PrismaClientInitializationError) {
    return unavailable(error, "Database temporarily unavailable. Please try again later.");
  }

  if (!(error instanceof Prisma.PrismaClientKnownRequestError)) {
    // Raw pg/driver errors (and non-Prisma errors) carrying a SQLSTATE code.
    if (typeof error.code === "string" && PG_ERRORS[error.code]) {
      return fromPgCode(error.code, error);
    }
    return null;
  }

  switch (error.code) {
    case "P1001": case "P1002": case "P1008": case "P1017": case "P2024":
      return unavailable(error);
    case "P2000": case "P2005": case "P2006": case "P2011": case "P2012": case "P2019":
      return new AppError({ statusCode: 422, code: "validation_error", message: "A value is invalid for its field.", cause: error });
    case "P2002":
      return new AppError({ statusCode: 409, code: "conflict", message: "A record with these values already exists.", cause: error });
    case "P2003":
      return new AppError({ statusCode: 422, code: "invalid_reference", message: "A referenced record does not exist.", cause: error });
    case "P2004":
      return new AppError({ statusCode: 422, code: "constraint_violation", message: "The request violates a data rule.", cause: error });
    case "P2039": {
      // Driver adapter error (CHECK/constraint trigger failure).
      const pgCode = error.meta?.driverAdapterError?.cause?.originalCode;
      return fromPgCode(pgCode, error) || new AppError({
        statusCode: 422,
        code: "constraint_violation",
        message: "The request violates a data rule.",
        cause: error,
      });
    }
    case "P2010":
      // Raw query failed: meta.code holds the PostgreSQL SQLSTATE.
      return fromPgCode(error.meta?.code, error);
    case "P2025":
      return new AppError({ statusCode: 404, code: "not_found", message: "The requested resource was not found.", cause: error });
    default:
      return null;
  }
}

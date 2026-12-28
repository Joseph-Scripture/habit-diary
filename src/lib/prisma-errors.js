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
  // Connection exceptions / server shutdown / too many connections / statement timeout.
  "08000": { statusCode: 503, code: "service_unavailable", message: "Database temporarily unavailable.", headers: { "Retry-After": "5" } },
  "08001": { statusCode: 503, code: "service_unavailable", message: "Database temporarily unavailable.", headers: { "Retry-After": "5" } },
  "08003": { statusCode: 503, code: "service_unavailable", message: "Database temporarily unavailable.", headers: { "Retry-After": "5" } },
  "08004": { statusCode: 503, code: "service_unavailable", message: "Database temporarily unavailable.", headers: { "Retry-After": "5" } },
  "08006": { statusCode: 503, code: "service_unavailable", message: "Database temporarily unavailable.", headers: { "Retry-After": "5" } },
  "53300": { statusCode: 503, code: "service_unavailable", message: "Database temporarily unavailable.", headers: { "Retry-After": "5" } },
  "57014": { statusCode: 503, code: "service_unavailable", message: "Database temporarily unavailable.", headers: { "Retry-After": "5" } },
  "57P01": { statusCode: 503, code: "service_unavailable", message: "Database temporarily unavailable.", headers: { "Retry-After": "5" } },
  "57P02": { statusCode: 503, code: "service_unavailable", message: "Database temporarily unavailable.", headers: { "Retry-After": "5" } },
  "57P03": { statusCode: 503, code: "service_unavailable", message: "Database temporarily unavailable.", headers: { "Retry-After": "5" } },
};

// Schema drift (missing migration): retryable from the client's perspective, and
// the real SQL error is logged server-side for the operator.
const SCHEMA_ERRORS = new Set(["3F000", "42P01", "42P06", "42P07", "42701", "42703", "42883"]);

const schemaOutOfDate = (cause) => new AppError({
  statusCode: 503,
  code: "service_unavailable",
  message: "The service is temporarily unavailable because the database schema is out of date.",
  headers: { "Retry-After": "60" },
  cause,
});

function fromPgCode(code, cause) {
  const mapped = PG_ERRORS[code];
  if (mapped) return new AppError({ ...mapped, cause });
  if (SCHEMA_ERRORS.has(code)) return schemaOutOfDate(cause);
  return null;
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

const UNAVAILABLE_DRIVER_KINDS = new Set([
  "DatabaseNotReachable",
  "ConnectionClosed",
  "SocketTimeout",
  "TlsConnectionError",
  "TooManyConnections",
]);

function driverAdapterCause(error) {
  const candidates = [
    error?.meta?.driverAdapterError,
    error?.name === "DriverAdapterError" ? error : null,
    error?.cause?.name === "DriverAdapterError" ? error.cause : null,
    error?.cause?.meta?.driverAdapterError,
  ];
  for (const candidate of candidates) {
    if (candidate?.cause && typeof candidate.cause === "object") return candidate.cause;
  }
  return null;
}

function fromDriverAdapterError(error) {
  const cause = driverAdapterCause(error);
  if (!cause) return null;

  const kind = typeof cause.kind === "string" ? cause.kind : null;
  if (kind && UNAVAILABLE_DRIVER_KINDS.has(kind)) return unavailable(error);

  const code = cause.originalCode ?? cause.code;
  if (typeof code === "string") return fromPgCode(code, error);
  return null;
}

/**
 * Translate Prisma / driver errors caused by client input into safe AppErrors.
 * Anything not recognised returns null and becomes a generic 500 (the central
 * error handler logs the full original error and cause chain).
 */
export function mapPrismaError(error) {
  if (!error || typeof error !== "object") return null;

  const ruleError = mapDatabaseRuleError(error);
  if (ruleError) return ruleError;

  if (error instanceof Prisma.PrismaClientInitializationError) {
    return unavailable(error, "Database temporarily unavailable. Please try again later.");
  }

  if (!(error instanceof Prisma.PrismaClientKnownRequestError)) {
    if (typeof error.code === "string") {
      const mapped = fromPgCode(error.code, error);
      if (mapped) return mapped;
    }
    // Raw pg/driver errors (and non-Prisma errors) carrying a SQLSTATE or a
    // structured driver-adapter cause.
    return fromDriverAdapterError(error);
  }

  switch (error.code) {
    case "P1000": case "P1001": case "P1002": case "P1003": case "P1004":
    case "P1005": case "P1006": case "P1007": case "P1008": case "P1009":
    case "P1010": case "P1011": case "P1012": case "P1013": case "P1014":
    case "P1015": case "P1016": case "P1017": case "P2024":
      return unavailable(error);
    case "P2021": case "P2022":
      return schemaOutOfDate(error);
    case "P2028": case "P2034":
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
      return fromPgCode(pgCode, error)
        || fromDriverAdapterError(error)
        || new AppError({
          statusCode: 422,
          code: "constraint_violation",
          message: "The request violates a data rule.",
          cause: error,
        });
    }
    case "P2010":
      // Raw query failed: meta.code holds the PostgreSQL SQLSTATE.
      return fromPgCode(error.meta?.code, error)
        || fromDriverAdapterError(error);
    case "P2025":
      return new AppError({ statusCode: 404, code: "not_found", message: "The requested resource was not found.", cause: error });
    default:
      return null;
  }
}

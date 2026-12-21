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
    case "P2010":
      // Raw query failed: meta.code holds the PostgreSQL SQLSTATE.
      return fromPgCode(error.meta?.code, error);
    case "P2025":
      return new AppError({ statusCode: 404, code: "not_found", message: "The requested resource was not found.", cause: error });
    default:
      return null;
  }
}

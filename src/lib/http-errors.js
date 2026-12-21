import { AppError } from "./app-error.js";

/**
 * Translate body-parser / Express request errors (malformed JSON, oversized
 * payload, unsupported encoding) into safe AppErrors.
 */
export function mapHttpError(error) {
  if (!error || typeof error !== "object") return null;

  switch (error.type) {
    case "entity.too.large":
      return new AppError({ statusCode: 413, code: "payload_too_large", message: "Request body is too large.", cause: error });
    case "entity.parse.failed":
      return new AppError({ statusCode: 400, code: "invalid_json", message: "Request body must be valid JSON.", cause: error });
    case "charset.unsupported":
    case "encoding.unsupported":
      return new AppError({ statusCode: 415, code: "unsupported_media_type", message: "Unsupported request encoding.", cause: error });
    default:
      break;
  }

  if (error.status === 413) {
    return new AppError({ statusCode: 413, code: "payload_too_large", message: "Request body is too large.", cause: error });
  }
  if (error.status === 400 && error.expose) {
    return new AppError({ statusCode: 400, code: "invalid_request", message: "The request could not be parsed.", cause: error });
  }
  return null;
}

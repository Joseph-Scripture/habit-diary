import { AppError } from "./app-error.js";

export const DEFAULT_LIMIT = 20;
export const MAX_LIMIT = 100;

const invalid = (field, message) =>
  new AppError({
    statusCode: 422,
    code: "validation_error",
    message: "The request contains invalid data.",
    details: { fieldErrors: { [field]: [message] } },
  });

export function encodeCursor(offset) {
  return Buffer.from(JSON.stringify({ offset }), "utf8").toString("base64url");
}

/**
 * Parse `limit` and an opaque offset cursor into repository skip/take inputs.
 * Services request `limit + 1` rows to detect whether another page exists.
 */
export function parsePagination({ limit, cursor } = {}) {
  let perPage = DEFAULT_LIMIT;
  if (limit !== undefined) {
    const value = Number(limit);
    if (!Number.isInteger(value) || value < 1 || value > MAX_LIMIT) {
      throw invalid("limit", `limit must be an integer between 1 and ${MAX_LIMIT}.`);
    }
    perPage = value;
  }

  let offset = 0;
  if (cursor !== undefined && cursor !== "") {
    try {
      const decoded = JSON.parse(Buffer.from(String(cursor), "base64url").toString("utf8"));
      if (!Number.isInteger(decoded?.offset) || decoded.offset < 0) throw new Error("bad offset");
      offset = decoded.offset;
    } catch {
      throw invalid("cursor", "cursor is invalid.");
    }
  }

  return { limit: perPage, offset };
}

export function paginate(rows, { limit, offset }) {
  const hasMore = rows.length > limit;
  return {
    items: hasMore ? rows.slice(0, limit) : rows,
    nextCursor: hasMore ? encodeCursor(offset + limit) : null,
  };
}

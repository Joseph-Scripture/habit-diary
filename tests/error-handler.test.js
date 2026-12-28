import test from "node:test";
import assert from "node:assert/strict";
import { Prisma } from "@prisma/client";
import { errorHandler } from "../src/middlewares/error-handler.js";
import { mapPrismaError } from "../src/lib/prisma-errors.js";

function runHandler(err) {
  const req = { id: "req-1", method: "PUT", originalUrl: "/v1/journal/2026-12-28?x=1" };
  const headers = {};
  let statusCode = 200;
  let payload = null;
  let nextErr = null;
  const res = {
    headersSent: false,
    setHeader(name, value) { headers[name] = value; },
    status(code) { statusCode = code; return this; },
    json(body) { payload = body; return this; },
  };
  const originalWrite = process.stderr.write;
  let stderr = "";
  process.stderr.write = (chunk) => {
    stderr += String(chunk);
    return true;
  };
  try {
    errorHandler(err, req, res, (next) => { nextErr = next; });
  } finally {
    process.stderr.write = originalWrite;
  }
  return { statusCode, payload, headers, stderr, nextErr };
}

test("unhandled errors log the real message, cause chain and meta before returning a generic 500", () => {
  const root = new Error("column \"created_at\" does not exist");
  root.code = "EUNKNOWN";
  const err = new Error("Raw query failed while saving journal entry", { cause: root });
  err.name = "PrismaClientUnknownRequestError";
  err.meta = { operation: "journalEntry.upsert" };

  const result = runHandler(err);
  assert.equal(result.statusCode, 500);
  assert.deepEqual(result.payload, {
    error: { code: "internal_error", message: "An unexpected error occurred." },
  });
  assert.equal(result.nextErr, null);

  const entry = JSON.parse(result.stderr.trim());
  assert.equal(entry.event, "Unhandled error");
  assert.equal(entry.message, "column \"created_at\" does not exist");
  assert.equal(entry.error.message, "Raw query failed while saving journal entry");
  assert.equal(entry.error.cause.message, "column \"created_at\" does not exist");
  assert.equal(entry.error.cause.code, "EUNKNOWN");
  assert.equal(entry.error.meta.operation, "journalEntry.upsert");
  assert.equal(entry.method, "PUT");
  assert.equal(entry.path, "/v1/journal/2026-12-28?x=1");
  assert.equal(entry.requestId, "req-1");
  assert.ok(entry.error.stack);
});

test("schema-drift database errors become a retryable 503 and log the underlying SQL error", () => {
  const dbError = new Prisma.PrismaClientKnownRequestError("Raw query failed.", {
    code: "P2010",
    clientVersion: "test",
    meta: {
      code: "42703",
      driverAdapterError: {
        name: "DriverAdapterError",
        cause: { kind: "postgres", code: "42703", message: "column \"created_at\" does not exist" },
      },
    },
  });
  const mapped = mapPrismaError(dbError);
  assert.equal(mapped.statusCode, 503);
  assert.equal(mapped.code, "service_unavailable");
  assert.match(mapped.message, /schema is out of date/i);

  const result = runHandler(dbError);
  assert.equal(result.statusCode, 503);
  assert.equal(result.payload.error.code, "service_unavailable");
  assert.equal(result.headers["Retry-After"], "60");

  const entry = JSON.parse(result.stderr.trim());
  assert.equal(entry.event, "Request failed");
  assert.equal(entry.message, "column \"created_at\" does not exist");
  assert.equal(entry.error.code, "P2010");
  assert.equal(entry.error.meta.driverAdapterError.cause.code, "42703");
});

test("connection failures and invalidated transactions map to 503 instead of 422", () => {
  const closed = new Prisma.PrismaClientKnownRequestError("Transaction closed", {
    code: "P2039",
    clientVersion: "test",
    meta: {
      driverAdapterError: {
        name: "DriverAdapterError",
        cause: { kind: "ConnectionClosed" },
      },
    },
  });
  const mappedClosed = mapPrismaError(closed);
  assert.equal(mappedClosed.statusCode, 503);
  assert.equal(mappedClosed.code, "service_unavailable");

  const raw = new Error("connection terminated unexpectedly");
  raw.code = "08006";
  const mappedRaw = mapPrismaError(raw);
  assert.equal(mappedRaw.statusCode, 503);
  assert.equal(mappedRaw.code, "service_unavailable");
});

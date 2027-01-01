import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { RequestMetricsService } from "../src/services/request-metrics.service.js";
import { createRequestMetricsMiddleware, shouldTrackRequest } from "../src/middlewares/request-metrics.js";
import { RequestMetricsRepository } from "../src/repositories/request-metrics.repository.js";
import { AdminRepository } from "../src/repositories/admin.repository.js";

test("shouldTrackRequest counts non-admin /v1 API requests including failed routes", () => {
  assert.equal(shouldTrackRequest({ method: "GET", path: "/v1/habits" }), true);
  assert.equal(shouldTrackRequest({ method: "POST", path: "/v1/auth/login" }), true);
  assert.equal(shouldTrackRequest({ method: "GET", path: "/v1/does-not-exist" }), true);
  assert.equal(shouldTrackRequest({ method: "GET", path: "/v1" }), true);
  assert.equal(shouldTrackRequest({ method: "GET", path: "/v1/admin/overview" }), false);
  assert.equal(shouldTrackRequest({ method: "GET", path: "/v1/admin" }), false);
  assert.equal(shouldTrackRequest({ method: "GET", path: "/V1/ADMIN/overview" }), false);
  assert.equal(shouldTrackRequest({ method: "GET", path: "/V1/TODAY" }), true);
  assert.equal(shouldTrackRequest({ method: "GET", path: "/healthz" }), false);
  assert.equal(shouldTrackRequest({ method: "GET", path: "/docs" }), false);
  assert.equal(shouldTrackRequest({ method: "GET", path: "/docs.json" }), false);
  assert.equal(shouldTrackRequest({ method: "GET", path: "/" }), false);
  assert.equal(shouldTrackRequest({ method: "OPTIONS", path: "/v1/auth/login" }), false);
});

test("request metrics middleware records once on finish or close without using the client IP", () => {
  let calls = 0;
  let throwNext = false;
  const middleware = createRequestMetricsMiddleware({
    record: (...args) => {
      assert.deepEqual(args, []);
      calls += 1;
      if (throwNext) throw new Error("buffer failure");
    },
  });

  const req = { method: "GET", path: "/v1/today", ip: "203.0.113.9" };
  const res = new EventEmitter();
  let nextCalled = false;
  middleware(req, res, () => { nextCalled = true; });
  assert.equal(nextCalled, true);
  res.emit("finish");
  res.emit("close");
  res.emit("finish");
  assert.equal(calls, 1);

  const skippedRes = new EventEmitter();
  middleware({ method: "GET", path: "/healthz", ip: "203.0.113.9" }, skippedRes, () => {});
  skippedRes.emit("finish");
  assert.equal(calls, 1);

  throwNext = true;
  const throwingRes = new EventEmitter();
  middleware({ method: "GET", path: "/v1/today", ip: "203.0.113.9" }, throwingRes, () => {});
  assert.doesNotThrow(() => throwingRes.emit("finish"));
  assert.equal(calls, 2);
});

test("metrics service aligns UTC 10-second buckets and merges counts per bucket", async () => {
  const batches = [];
  const service = new RequestMetricsService({ record: async (rows) => { batches.push(rows); return rows.length; } }, {
    now: () => Date.parse("2026-12-30T12:00:19.900Z"),
    logger: { warn() {} },
  });

  service.record(Date.parse("2026-12-30T12:00:09.999Z"));
  service.record(Date.parse("2026-12-30T12:00:10.000Z"));
  service.record();
  service.record();
  assert.equal(service.pendingKeys, 2);

  const recorded = await service.flush();
  assert.equal(recorded, 2);
  assert.equal(service.pendingKeys, 0);
  assert.deepEqual(
    batches[0].map((row) => `${row.bucketStart}|${row.requests}`).sort(),
    [
      "2026-12-30T12:00:00.000Z|1",
      "2026-12-30T12:00:10.000Z|3",
    ],
  );
  assert.ok(batches[0].every((row) => !("network" in row)));
});

test("failed flush keeps counts and merges with new records", async () => {
  let fail = true;
  const batches = [];
  const warns = [];
  const service = new RequestMetricsService({
    async record(rows) {
      if (fail) throw new Error("database down");
      batches.push(rows);
      return rows.length;
    },
  }, {
    now: () => Date.parse("2026-12-30T12:00:05.000Z"),
    logger: { warn: (message) => warns.push(message) },
  });

  service.record();
  await assert.rejects(service.flush(), /database down/);
  assert.equal(service.pendingKeys, 1);

  service.record();
  fail = false;
  await service.flush();
  assert.equal(batches.length, 1);
  assert.equal(batches[0].length, 1);
  assert.equal(batches[0][0].requests, 2);
  assert.equal(service.pendingKeys, 0);
});

test("stop clears the timer and flushes pending counts", async () => {
  const batches = [];
  const service = new RequestMetricsService({ record: async (rows) => { batches.push(rows); return rows.length; } }, {
    flushIntervalMs: 60_000,
    now: () => Date.parse("2026-12-30T12:00:05.000Z"),
    logger: { warn() {} },
  });
  service.start();
  assert.ok(service.timer);
  service.record();
  await service.stop();
  assert.equal(service.timer, null);
  assert.equal(batches.length, 1);
  assert.equal(batches[0][0].requests, 1);
});

test("repositories call the security-definer functions with JSON and arguments", async () => {
  const calls = [];
  const db = {
    async $queryRaw(strings, ...values) {
      calls.push({ sql: strings.join("?"), values });
      if (strings.join("?").includes("admin_overview")) return [{ overview: { usersTotal: 2 } }];
      if (strings.join("?").includes("request_metrics_purge")) return [{ deleted: 4 }];
      return [{ recorded: 2 }];
    },
  };
  const metricsRepo = new RequestMetricsRepository(db);
  const recorded = await metricsRepo.record([
    { bucketStart: "2026-12-30T12:00:00.000Z", requests: 2 },
  ]);
  assert.equal(recorded, 2);
  assert.match(calls[0].sql, /request_metrics_record\(\?::jsonb\)/);
  assert.equal(typeof calls[0].values[0], "string");
  assert.deepEqual(JSON.parse(calls[0].values[0]), [
    { bucketStart: "2026-12-30T12:00:00.000Z", requests: 2 },
  ]);

  const now = new Date("2026-12-30T12:00:00.000Z");
  const purged = await metricsRepo.purgeOlderThan(now);
  assert.equal(purged, 4);
  assert.match(calls[1].sql, /request_metrics_purge\(\?\)/);
  assert.equal(calls[1].values[0], now);

  const adminRepo = new AdminRepository(db);
  const overview = await adminRepo.getOverview("a".repeat(64), now);
  assert.deepEqual(overview, { usersTotal: 2 });
  assert.match(calls[2].sql, /admin_overview\(\?, \?\)/);
  assert.deepEqual(calls[2].values, ["a".repeat(64), now]);
});

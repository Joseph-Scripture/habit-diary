import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { maskNetwork } from "../src/lib/ip-network.js";
import { RequestMetricsService } from "../src/services/request-metrics.service.js";
import { createRequestMetricsMiddleware, shouldTrackRequest } from "../src/middlewares/request-metrics.js";
import { RequestMetricsRepository } from "../src/repositories/request-metrics.repository.js";
import { AdminRepository } from "../src/repositories/admin.repository.js";

test("maskNetwork masks IPv4 to /24, IPv6 to /64 and normalizes mapped addresses", () => {
  assert.equal(maskNetwork("203.0.113.42"), "203.0.113.0/24");
  assert.equal(maskNetwork(" 198.51.100.7 "), "198.51.100.0/24");
  assert.equal(maskNetwork("::ffff:203.0.113.42"), "203.0.113.0/24");
  assert.equal(maskNetwork("2001:db8:abcd:1234:5678:9abc:def0:1111"), "2001:db8:abcd:1234::/64");
  assert.equal(maskNetwork("2001:0db8:0abc:0000:0000:0000:0000:0001"), "2001:db8:abc::/64");
  assert.equal(maskNetwork("::1"), "::/64");
  assert.equal(maskNetwork("fe80::1%eth0"), "fe80::/64");
  assert.equal(maskNetwork("2001:db8::192.0.2.33"), "2001:db8::/64");
  assert.equal(maskNetwork("2001:db8:1:2:3:4:192.0.2.1"), "2001:db8:1:2::/64");
});

test("maskNetwork returns unknown for missing or malformed input", () => {
  for (const value of [undefined, null, "", "   ", "not-an-ip", "999.1.1.1", "1.2.3", "1.2.3.4.5", "2001:db8::1::2", 123]) {
    assert.equal(maskNetwork(value), "unknown");
  }
});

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

test("request metrics middleware records once on finish or close and never throws", () => {
  const recorded = [];
  const middleware = createRequestMetricsMiddleware({
    record: (ip) => {
      if (ip === "boom") throw new Error("buffer failure");
      recorded.push(ip);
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
  assert.deepEqual(recorded, ["203.0.113.9"]);

  const skippedRes = new EventEmitter();
  middleware({ method: "GET", path: "/healthz", ip: "203.0.113.9" }, skippedRes, () => {});
  skippedRes.emit("finish");
  assert.equal(recorded.length, 1);

  const throwingRes = new EventEmitter();
  middleware({ method: "GET", path: "/v1/today", ip: "boom" }, throwingRes, () => {});
  assert.doesNotThrow(() => throwingRes.emit("finish"));
});

test("metrics service aligns UTC 10-second buckets and merges per network", async () => {
  const batches = [];
  const service = new RequestMetricsService({ record: async (rows) => { batches.push(rows); return rows.length; } }, {
    now: () => Date.parse("2026-12-30T12:00:19.900Z"),
    logger: { warn() {} },
  });

  service.record("203.0.113.1");
  service.record("203.0.113.200");
  service.record("198.51.100.4");
  service.record("2001:db8:abcd:1234::1");
  service.record("2001:db8:abcd:1234::2");
  assert.equal(service.pendingKeys, 3);

  const recorded = await service.flush();
  assert.equal(recorded, 3);
  assert.equal(service.pendingKeys, 0);
  assert.deepEqual(
    batches[0].map((row) => `${row.bucketStart}|${row.network}|${row.requests}`).sort(),
    [
      "2026-12-30T12:00:10.000Z|198.51.100.0/24|1",
      "2026-12-30T12:00:10.000Z|2001:db8:abcd:1234::/64|2",
      "2026-12-30T12:00:10.000Z|203.0.113.0/24|2",
    ],
  );
});

test("metrics service caps distinct buffer keys and routes overflow to other", async () => {
  const batches = [];
  const service = new RequestMetricsService({ record: async (rows) => { batches.push(rows); return rows.length; } }, {
    maxBufferKeys: 2,
    now: () => Date.parse("2026-12-30T12:00:05.000Z"),
  });

  service.record("203.0.113.1");
  service.record("198.51.100.1");
  service.record("192.0.2.1");
  service.record("192.0.2.2");
  assert.equal(service.pendingKeys, 3);
  await service.flush();
  const byNetwork = Object.fromEntries(batches[0].map((row) => [row.network, row.requests]));
  assert.deepEqual(byNetwork, {
    "203.0.113.0/24": 1,
    "198.51.100.0/24": 1,
    other: 2,
  });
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

  service.record("203.0.113.1");
  await assert.rejects(service.flush(), /database down/);
  assert.equal(service.pendingKeys, 1);

  service.record("203.0.113.2");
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
  service.record("203.0.113.5");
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
    { bucketStart: "2026-12-30T12:00:00.000Z", network: "203.0.113.0/24", requests: 2 },
  ]);
  assert.equal(recorded, 2);
  assert.match(calls[0].sql, /request_metrics_record\(\?::jsonb\)/);
  assert.equal(typeof calls[0].values[0], "string");
  assert.deepEqual(JSON.parse(calls[0].values[0]), [
    { bucketStart: "2026-12-30T12:00:00.000Z", network: "203.0.113.0/24", requests: 2 },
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

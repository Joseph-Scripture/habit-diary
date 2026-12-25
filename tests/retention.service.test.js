import test from "node:test";
import assert from "node:assert/strict";
import { AiRequestRepository } from "../src/repositories/ai-request.repository.js";
import { RetentionService } from "../src/services/retention.service.js";
import { createApp } from "../src/app.js";
import { FakeAuthRepo, createFakeMailer, testEnv, stubDb } from "./helpers/fake-auth-repo.js";
import { FakeHabitRepo } from "./helpers/fake-habit-repo.js";
import { FakeJournalRepo } from "./helpers/fake-journal-repo.js";
import { FakeAiRequestRepo } from "./helpers/fake-ai-request-repo.js";

const NOW = new Date("2026-12-21T12:00:00.000Z");
const DAY_MS = 24 * 60 * 60 * 1000;

test("AiRequestRepository purges older rows in bounded batches through the retention function", async () => {
  const calls = [];
  const batchResults = [2, 2, 1];
  let nextBatch = 0;
  const db = {
    $queryRaw: async (strings, ...values) => {
      calls.push({ sql: strings.join("?"), values });
      return [{ deleted: batchResults[nextBatch++] }];
    },
  };
  const repo = new AiRequestRepository(db);
  const cutoff = new Date("2026-06-24T12:00:00.000Z");

  const deleted = await repo.purgeOlderThan(cutoff, { batchSize: 2 });

  assert.equal(deleted, 5);
  assert.equal(calls.length, 3);
  for (const call of calls) {
    assert.match(call.sql, /retention_purge_ai_requests\(\?, \?\)/);
    assert.deepEqual(call.values, [cutoff, 2]);
  }
});

test("RetentionService purges expired auth rows and AI requests older than the retention window", async () => {
  const now = NOW;
  const authCalls = [];
  const authRepo = {
    purgeExpired: async (at) => {
      authCalls.push(at);
      return { sessions: 3, passwordResets: 2 };
    },
  };
  const aiRepo = new FakeAiRequestRepo();
  const cutoff = new Date(now.getTime() - 180 * DAY_MS);
  const old = aiRepo.seed({ createdAt: new Date(cutoff.getTime() - 1) });
  const boundary = aiRepo.seed({ createdAt: cutoff });
  const recent = aiRepo.seed({ createdAt: new Date(cutoff.getTime() + 1) });

  const service = new RetentionService(authRepo, aiRepo, {
    retentionDays: 180,
    batchSize: 2,
    now: () => now,
  });

  const first = await service.run();
  assert.deepEqual(first, { sessions: 3, passwordResets: 2, aiRequests: 1 });
  assert.deepEqual(authCalls, [now]);
  assert.deepEqual([...aiRepo.rows.keys()].sort(), [boundary.id, recent.id].sort());
  assert.deepEqual(aiRepo.batchSizes, [1]);

  // Idempotent: a second run removes nothing and re-runs expired auth cleanup.
  const second = await service.run();
  assert.deepEqual(second, { sessions: 3, passwordResets: 2, aiRequests: 0 });
});

test("RetentionService respects batching, cutoff boundary and configurable retention days", async () => {
  const aiRepo = new FakeAiRequestRepo();
  const authRepo = { purgeExpired: async () => ({ sessions: 0, passwordResets: 0 }) };
  const cutoff = new Date(NOW.getTime() - 35 * DAY_MS);
  const oldRows = [];
  for (let i = 0; i < 5; i += 1) {
    oldRows.push(aiRepo.seed({ createdAt: new Date(cutoff.getTime() - 1000 - i) }));
  }
  const recent = aiRepo.seed({ createdAt: new Date(cutoff.getTime()) });

  const service = new RetentionService(authRepo, aiRepo, {
    retentionDays: 35,
    batchSize: 2,
    now: () => NOW,
  });
  const counts = await service.run();

  assert.equal(counts.aiRequests, 5);
  assert.deepEqual(aiRepo.batchSizes, [2, 2, 1]);
  assert.deepEqual([...aiRepo.rows.keys()], [recent.id]);
  assert.equal(aiRepo.rows.has(oldRows[0].id), false);
});

test("createApp wires the retention service with injected repositories and configured limits", async () => {
  const authRepo = new FakeAuthRepo();
  const aiRepo = new FakeAiRequestRepo();
  const old = aiRepo.seed({ createdAt: new Date(NOW.getTime() - 36 * DAY_MS) });
  const recent = aiRepo.seed({ createdAt: new Date(NOW.getTime() - 1 * DAY_MS) });

  const app = createApp({
    db: stubDb,
    env: {
      ...testEnv,
      AI_REQUEST_RETENTION_DAYS: 35,
      AI_REQUEST_PURGE_BATCH_SIZE: 1,
    },
    corsOrigins: testEnv.CORS_ORIGINS,
    mailer: createFakeMailer(),
    authRepository: authRepo,
    habitRepository: new FakeHabitRepo(),
    journalRepository: new FakeJournalRepo(),
    aiRequestRepository: aiRepo,
  });

  const counts = await app.locals.retentionService.run();
  assert.equal(counts.aiRequests, 1);
  assert.equal(aiRepo.rows.has(old.id), false);
  assert.equal(aiRepo.rows.has(recent.id), true);
});

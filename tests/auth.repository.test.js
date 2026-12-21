import test from "node:test";
import assert from "node:assert/strict";
import { AuthRepository } from "../src/repositories/auth.repository.js";

test("purgeExpired deletes expired sessions and resets without a transaction", async () => {
  const calls = [];
  const db = {
    session: {
      deleteMany: async (args) => {
        calls.push(["session", args]);
        return { count: 3 };
      },
    },
    passwordReset: {
      deleteMany: async (args) => {
        calls.push(["passwordReset", args]);
        return { count: 2 };
      },
    },
  };
  const repo = new AuthRepository(db);
  const now = new Date("2026-12-21T12:00:00.000Z");

  const result = await repo.purgeExpired(now);

  assert.deepEqual(result, { sessions: 3, passwordResets: 2 });
  assert.equal(calls.length, 2);
  const sessionCall = calls.find(([name]) => name === "session")[1];
  assert.deepEqual(sessionCall.where, { expiresAt: { lt: now } });
  const resetCall = calls.find(([name]) => name === "passwordReset")[1];
  assert.deepEqual(resetCall.where, {
    OR: [{ expiresAt: { lt: now } }, { usedAt: { not: null } }],
  });
});

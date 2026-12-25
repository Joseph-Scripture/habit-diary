import test from "node:test";
import assert from "node:assert/strict";
import {
  createTenantDb,
  runWithUserContext,
  wrapTenantService,
} from "../src/db/tenant-context.js";

const USER_A = "11111111-1111-1111-1111-111111111111";
const USER_B = "22222222-2222-2222-2222-222222222222";

function makeFakeDb() {
  const calls = [];
  let txCount = 0;
  const tx = {
    $queryRaw: async (strings, ...values) => {
      calls.push({ sql: strings.join("?"), values, tx: true });
      return [];
    },
    goal: {
      findMany: async (args) => {
        calls.push({ operation: "goal.findMany", args, tx: true });
        return [{ id: 1 }];
      },
    },
  };
  const base = {
    $transaction: async (fn) => {
      txCount += 1;
      calls.push({ transaction: true });
      return fn(tx);
    },
    goal: {
      findMany: async (args) => {
        calls.push({ operation: "goal.findMany", args, tx: false });
        return [{ id: 1 }];
      },
    },
  };
  return { base, tx, calls, getTxCount: () => txCount };
}

test("runWithUserContext sets a transaction-local user id and routes queries through tx", async () => {
  const { base, calls, getTxCount } = makeFakeDb();
  const tenantDb = createTenantDb(base);

  const result = await runWithUserContext(tenantDb, USER_A, () =>
    tenantDb.goal.findMany({ where: { title: "Mine" } }),
  );

  assert.deepEqual(result, [{ id: 1 }]);
  assert.equal(getTxCount(), 1);
  const setConfig = calls.find((call) => call.sql);
  assert.match(setConfig.sql, /set_config\('app\.current_user_id'/);
  assert.deepEqual(setConfig.values, [USER_A]);
  const query = calls.find((call) => call.operation === "goal.findMany");
  assert.equal(query.tx, true);
  assert.deepEqual(query.args, { where: { title: "Mine" } });
});

test("nested tenant context reuses the transaction for the same user and rejects switching users", async () => {
  const { base, getTxCount } = makeFakeDb();
  const tenantDb = createTenantDb(base);

  await runWithUserContext(tenantDb, USER_A, async () => {
    await runWithUserContext(tenantDb, USER_A, async () => {
      await tenantDb.goal.findMany({ where: { id: 1 } });
    });
    await assert.rejects(
      runWithUserContext(tenantDb, USER_B, async () => {}),
      /Cannot switch tenant user/,
    );
  });

  assert.equal(getTxCount(), 1);
});

test("createTenantDb falls back to the base client outside a context and preserves test doubles", async () => {
  const { base, calls } = makeFakeDb();
  const tenantDb = createTenantDb(base);

  await tenantDb.goal.findMany({ where: { id: 2 } });

  const query = calls.find((call) => call.operation === "goal.findMany");
  assert.equal(query.tx, false);

  // A stub without $transaction (as used by database-free HTTP tests) works.
  const stub = {
    $queryRaw: async () => [{ ok: true }],
  };
  const stubTenant = createTenantDb(stub);
  assert.equal(await runWithUserContext(stubTenant, USER_A, () => 42), 42);
});

test("wrapTenantService runs public user methods in context and leaves helpers untouched", async () => {
  const { base, calls, getTxCount } = makeFakeDb();
  const tenantDb = createTenantDb(base);
  const service = {
    async listGoals(userId) {
      return this._load(userId);
    },
    async _load(userId) {
      return tenantDb.goal.findMany({ where: { userId } });
    },
    helper(value) {
      return value;
    },
  };
  const wrapped = wrapTenantService(service, tenantDb);

  const rows = await wrapped.listGoals(USER_A);
  assert.deepEqual(rows, [{ id: 1 }]);
  assert.equal(getTxCount(), 1);
  assert.equal(calls.find((call) => call.operation === "goal.findMany").tx, true);

  // Private/non-user helpers do not open transactions.
  assert.equal(wrapped.helper(7), 7);
  assert.equal(getTxCount(), 1);
});

test("nested repository transactions reuse the active tenant transaction", async () => {
  const { base, tx, calls, getTxCount } = makeFakeDb();
  const tenantDb = createTenantDb(base);

  const result = await runWithUserContext(tenantDb, USER_A, async () => {
    const row = await tenantDb.goal.findMany({ where: { id: 1 } });
    const nested = await tenantDb.$transaction(async (nestedTx) => {
      assert.equal(nestedTx, tx);
      return tenantDb.goal.findMany({ where: { id: 2 } });
    });
    return { row, nested };
  });

  assert.equal(getTxCount(), 1);
  assert.deepEqual(result, { row: [{ id: 1 }], nested: [{ id: 1 }] });
  assert.equal(calls.filter((call) => call.operation === "goal.findMany").every((c) => c.tx), true);
  await assert.rejects(
    runWithUserContext(tenantDb, USER_A, () => tenantDb.$transaction([tenantDb.goal.findMany()])),
    /Array transactions are not supported/,
  );
});

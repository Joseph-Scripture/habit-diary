import test from "node:test";
import assert from "node:assert/strict";
import { AiService } from "../src/services/ai.service.js";
import { AiProviderError } from "../src/lib/ai/provider.js";
import { AI_LIMITS } from "../src/lib/ai/schemas.js";
import { FakeAuthRepo } from "./helpers/fake-auth-repo.js";
import { FakeHabitRepo } from "./helpers/fake-habit-repo.js";
import { FakeAiRequestRepo } from "./helpers/fake-ai-request-repo.js";
import { createFakeAiProvider, suggestionsResponse } from "./helpers/fake-ai-provider.js";

const NOW = new Date("2026-12-21T12:00:00.000Z");
const USAGE = { model: "test-model", inputTokens: 120, outputTokens: 45 };

function defaultResponder(req) {
  if (req.kind === "plan_goal") {
    return suggestionsResponse({
      milestones: [{ title: "Half marathon", description: "Build up to 21 km" }],
      habits: [{ title: "Morning run", unit: "km", targetAmount: 5, timesPerWeek: 3 }],
    }, USAGE);
  }
  if (req.kind === "break_down_milestone") {
    return suggestionsResponse({
      tasks: [{ title: "Book a gait analysis" }],
      habits: [{ title: "Strength session", unit: null, targetAmount: null, timesPerWeek: 2 }],
    }, USAGE);
  }
  return suggestionsResponse({
    habits: [{ title: "Evening stretch", unit: "min", targetAmount: 10, timesPerWeek: 5 }],
  }, USAGE);
}

async function setup({ provider, ...config } = {}) {
  const authRepo = new FakeAuthRepo();
  const goalRepo = new FakeHabitRepo();
  const aiRequestRepo = new FakeAiRequestRepo();
  const logs = [];
  const log = {
    warn: (msg, meta) => logs.push({ level: "warn", msg, meta }),
    info: () => {},
    error: () => {},
  };
  const user = await authRepo.createUser({ email: "alice@example.com", name: "Alice", passwordHash: "hash" });
  const goal = goalRepo.seedGoal(user.id, {
    title: "Read more",
    description: "One book a month",
    year: 2026,
  });
  const milestone = goalRepo.seedMilestone(goal.id, {
    title: "Finish 12 books",
    description: "One per month",
    dueDate: new Date("2026-12-31T00:00:00.000Z"),
  });
  const fakeProvider = provider || createFakeAiProvider((req) => defaultResponder(req));
  const service = new AiService(aiRequestRepo, fakeProvider, authRepo, goalRepo, {
    enabled: true,
    model: "test-model",
    ...config,
  }, { now: () => NOW, log });
  return { authRepo, goalRepo, aiRequestRepo, provider: fakeProvider, service, user, goal, milestone, logs };
}

test("plan_goal, break_down_milestone and suggest_habits return sanitized proposals only", async () => {
  const { authRepo, goalRepo, aiRequestRepo, provider, service, user, goal, milestone } = await setup();
  await authRepo.updateUser(user.id, { locale: "fr" });

  const rawPlan = {
    milestones: [
      { title: "  Milestone one  ", description: "  A description  " },
      { title: "", description: "dropped: blank title" },
      { title: "M".repeat(250), description: null, id: 99, position: 3 },
    ],
    habits: [
      { title: "Run", unit: " km ", targetAmount: 5, timesPerWeek: 3, id: 7 },
      { title: "Yes/no habit", unit: null, targetAmount: null, timesPerWeek: 7 },
      { title: "Mismatch", unit: "km", targetAmount: null, timesPerWeek: 3 },
      { title: "Too often", unit: null, targetAmount: null, timesPerWeek: 8 },
      { title: "Too precise", unit: "km", targetAmount: 1.234, timesPerWeek: 2 },
    ],
    tasks: [{ title: "tasks are not part of plan_goal" }],
    internalId: 42,
  };
  const rawBreakdown = {
    tasks: [{ title: "  Book a gait analysis  ", id: 5 }, { title: "   " }],
    habits: [{ title: "Strength session", unit: null, targetAmount: null, timesPerWeek: 2 }],
    milestones: [{ title: "not part of break_down_milestone" }],
  };
  const rawHabits = {
    habits: [{ title: "Evening stretch", unit: "min", targetAmount: 10, timesPerWeek: 5 }],
    tasks: [{ title: "not part of suggest_habits" }],
  };
  provider.suggest = async (request) => {
    provider.calls.push(request);
    const groups = request.kind === "plan_goal" ? rawPlan
      : request.kind === "break_down_milestone" ? rawBreakdown : rawHabits;
    return suggestionsResponse(groups, USAGE);
  };

  const plan = await service.suggest(user.id, { kind: "plan_goal", goalId: goal.id });
  assert.equal(plan.kind, "plan_goal");
  assert.deepEqual(plan.suggestions, {
    milestones: [
      { title: "Milestone one", description: "A description" },
      { title: "M".repeat(AI_LIMITS.maxTitleLength), description: null },
    ],
    habits: [
      { title: "Run", unit: "km", targetAmount: 5, timesPerWeek: 3 },
      { title: "Yes/no habit", unit: null, targetAmount: null, timesPerWeek: 7 },
    ],
  });

  const breakdown = await service.suggest(user.id, {
    kind: "break_down_milestone",
    goalId: goal.id,
    milestoneId: milestone.id,
  });
  assert.equal(breakdown.kind, "break_down_milestone");
  assert.deepEqual(breakdown.suggestions, {
    tasks: [{ title: "Book a gait analysis" }],
    habits: [{ title: "Strength session", unit: null, targetAmount: null, timesPerWeek: 2 }],
  });

  const habits = await service.suggest(user.id, { kind: "suggest_habits", goalId: goal.id });
  assert.equal(habits.kind, "suggest_habits");
  assert.deepEqual(habits.suggestions, {
    habits: [{ title: "Evening stretch", unit: "min", targetAmount: 10, timesPerWeek: 5 }],
  });

  // Proposals never persist anything to goals, milestones, habits or tasks.
  assert.equal(goalRepo.goals.size, 1);
  assert.equal(goalRepo.milestones.size, 1);
  assert.equal(goalRepo.habits.size, 0);
  assert.equal(goalRepo.tasks.size, 0);

  // Each provider call logs exactly one ai_requests row with usage metadata.
  assert.equal(aiRequestRepo.rows.size, 3);
  const rows = [...aiRequestRepo.rows.values()];
  assert.deepEqual(rows.map((r) => r.kind), ["plan_goal", "break_down_milestone", "suggest_habits"]);
  for (const row of rows) {
    assert.equal(row.userId, user.id);
    assert.equal(row.model, "test-model");
    assert.equal(row.inputTokens, 120);
    assert.equal(row.outputTokens, 45);
    assert.equal(row.costUsd, 0);
  }

  // Prompts carry only the chosen context, never identifiers, journal or check-in data.
  assert.equal(provider.calls.length, 3);
  const planCall = provider.calls[0];
  assert.equal(planCall.kind, "plan_goal");
  assert.equal(planCall.schema.type, "object");
  assert.match(planCall.system, /untrusted/i);
  assert.match(planCall.system, /French/);
  assert.match(planCall.user, /"title":"Read more"/);
  assert.match(planCall.user, /"description":"One book a month"/);
  assert.doesNotMatch(planCall.user, /alice@example\.com|Alice|password|journal|check/i);

  const breakdownCall = provider.calls[1];
  assert.match(breakdownCall.user, /"title":"Finish 12 books"/);
  assert.match(breakdownCall.user, /"dueDate":"2026-12-31"/);
  assert.doesNotMatch(breakdownCall.user, /alice@example\.com|Alice/);

  const habitsCall = provider.calls[2];
  assert.match(habitsCall.user, /"title":"Read more"/);
  assert.doesNotMatch(habitsCall.user, /Finish 12 books|alice@example\.com/);
});

test("cost accounting uses per-million token prices with 6 decimals and null usage is logged as null", async () => {
  const priced = await setup({ priceInputPerMillion: 2.5, priceOutputPerMillion: 10 });
  await priced.service.suggest(priced.user.id, { kind: "suggest_habits", goalId: priced.goal.id });
  const [row] = [...priced.aiRequestRepo.rows.values()];
  // 120 * 2.5 / 1e6 + 45 * 10 / 1e6 = 0.0003 + 0.00045
  assert.equal(row.costUsd, 0.00075);

  const unknown = await setup();
  unknown.provider.suggest = async (request) => {
    unknown.provider.calls.push(request);
    return suggestionsResponse({ habits: [] }, { model: "test-model" });
  };
  await unknown.service.suggest(unknown.user.id, { kind: "suggest_habits", goalId: unknown.goal.id });
  const [unknownRow] = [...unknown.aiRequestRepo.rows.values()];
  assert.equal(unknownRow.inputTokens, null);
  assert.equal(unknownRow.outputTokens, null);
  assert.equal(unknownRow.costUsd, null);
});

test("per-user rolling windows count only this user's ai_requests in the active window", async () => {
  const minute = await setup({ perMinuteLimit: 2, perDayLimit: 100 });
  minute.aiRequestRepo.seed({ userId: minute.user.id, createdAt: new Date(NOW.getTime() - 30_000) });
  minute.aiRequestRepo.seed({ userId: minute.user.id, createdAt: new Date(NOW.getTime() - 45_000) });
  minute.aiRequestRepo.seed({ userId: "someone-else", createdAt: NOW });
  // Outside the minute window but inside the day window.
  minute.aiRequestRepo.seed({ userId: minute.user.id, createdAt: new Date(NOW.getTime() - 2 * 60_000) });
  await assert.rejects(
    minute.service.suggest(minute.user.id, { kind: "suggest_habits", goalId: minute.goal.id }),
    (err) => {
      assert.equal(err.statusCode, 429);
      assert.equal(err.code, "ai_rate_limited");
      assert.equal(err.headers["Retry-After"], "60");
      assert.equal(err.details.window, "minute");
      return true;
    },
  );
  assert.equal(minute.provider.calls.length, 0);

  const day = await setup({ perMinuteLimit: 100, perDayLimit: 3 });
  day.aiRequestRepo.seed({ userId: day.user.id, createdAt: new Date(NOW.getTime() - 2 * 60_000) });
  day.aiRequestRepo.seed({ userId: day.user.id, createdAt: new Date(NOW.getTime() - 3 * 60_000) });
  day.aiRequestRepo.seed({ userId: day.user.id, createdAt: new Date(NOW.getTime() - 4 * 60_000) });
  day.aiRequestRepo.seed({ userId: day.user.id, createdAt: new Date(NOW.getTime() - 25 * 60 * 60_000) });
  day.aiRequestRepo.seed({ userId: "someone-else", createdAt: NOW });
  await assert.rejects(
    day.service.suggest(day.user.id, { kind: "suggest_habits", goalId: day.goal.id }),
    (err) => {
      assert.equal(err.statusCode, 429);
      assert.equal(err.code, "ai_rate_limited");
      assert.equal(err.headers["Retry-After"], "3600");
      assert.equal(err.details.window, "day");
      return true;
    },
  );
  assert.equal(day.provider.calls.length, 0);
});

test("global budget alerts at 50/80/100% once and blocks calls at the hard cap", async () => {
  const { service, aiRequestRepo, provider, user, goal, logs } = await setup({
    dailyBudgetUsd: 1,
    monthlyBudgetUsd: 100,
    perMinuteLimit: 100,
    perDayLimit: 100,
  });

  const otherSpend = (usd) => aiRequestRepo.seed({ userId: "someone-else", costUsd: usd, createdAt: NOW });

  otherSpend(0.5);
  await service.suggest(user.id, { kind: "suggest_habits", goalId: goal.id });
  assert.deepEqual(logs.map((l) => [l.meta.scope, l.meta.threshold]), [["daily", 50]]);

  otherSpend(0.3);
  await service.suggest(user.id, { kind: "suggest_habits", goalId: goal.id });
  assert.deepEqual(logs.map((l) => [l.meta.scope, l.meta.threshold]), [["daily", 50], ["daily", 80]]);

  otherSpend(0.2);
  await assert.rejects(
    service.suggest(user.id, { kind: "suggest_habits", goalId: goal.id }),
    (err) => err.statusCode === 503 && err.code === "ai_unavailable",
  );
  assert.equal(provider.calls.length, 2);
  assert.deepEqual(logs.map((l) => l.meta.threshold), [50, 80, 100]);

  // A second blocked call neither calls the provider nor duplicates the alert.
  await assert.rejects(
    service.suggest(user.id, { kind: "suggest_habits", goalId: goal.id }),
    (err) => err.statusCode === 503 && err.code === "ai_unavailable",
  );
  assert.equal(provider.calls.length, 2);
  assert.equal(logs.length, 3);

  // Monthly hard cap applies independently of the daily cap.
  const monthly = await setup({
    dailyBudgetUsd: 100,
    monthlyBudgetUsd: 1,
    perMinuteLimit: 100,
    perDayLimit: 100,
  });
  monthly.aiRequestRepo.seed({ userId: "someone-else", costUsd: 1, createdAt: NOW });
  await assert.rejects(
    monthly.service.suggest(monthly.user.id, { kind: "suggest_habits", goalId: monthly.goal.id }),
    (err) => err.statusCode === 503 && err.code === "ai_unavailable",
  );
  assert.equal(monthly.provider.calls.length, 0);
  assert.equal(monthly.logs[0].meta.scope, "monthly");
  assert.equal(monthly.logs[0].meta.threshold, 100);
});

test("failed provider calls log null usage, count toward limits and map to 503", async () => {
  const provider = createFakeAiProvider(
    () => new AiProviderError("http_error", "The AI provider returned HTTP 500.", { status: 500, retryable: true }),
  );
  const { service, aiRequestRepo, user, goal, logs } = await setup({ provider, perMinuteLimit: 1 });

  await assert.rejects(
    service.suggest(user.id, { kind: "suggest_habits", goalId: goal.id }),
    (err) => err.statusCode === 503 && err.code === "ai_provider_unavailable",
  );
  assert.equal(provider.calls.length, 1);
  const [row] = [...aiRequestRepo.rows.values()];
  assert.equal(row.userId, user.id);
  assert.equal(row.kind, "suggest_habits");
  assert.equal(row.model, "test-model");
  assert.equal(row.inputTokens, null);
  assert.equal(row.outputTokens, null);
  assert.equal(row.costUsd, null);
  assert.equal(logs.length, 1);
  assert.equal(logs[0].meta.code, "http_error");

  // A failed call is still one ai_requests row, so it counts toward the window.
  await assert.rejects(
    service.suggest(user.id, { kind: "suggest_habits", goalId: goal.id }),
    (err) => err.statusCode === 429 && err.code === "ai_rate_limited",
  );
  assert.equal(provider.calls.length, 1);
});

test("only one in-flight request per user; the guard is released afterwards", async () => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const provider = {
    calls: [],
    async suggest(request) {
      this.calls.push(request);
      await gate;
      return suggestionsResponse({ habits: [] }, USAGE);
    },
  };
  const { service, user, goal } = await setup({ provider });

  const first = service.suggest(user.id, { kind: "suggest_habits", goalId: goal.id });
  await assert.rejects(
    service.suggest(user.id, { kind: "suggest_habits", goalId: goal.id }),
    (err) => err.statusCode === 409 && err.code === "ai_request_in_progress",
  );
  release();
  assert.equal((await first).kind, "suggest_habits");
  assert.equal(provider.calls.length, 1);

  // The guard is released once the call settles.
  const again = await service.suggest(user.id, { kind: "suggest_habits", goalId: goal.id });
  assert.equal(again.kind, "suggest_habits");
  assert.equal(provider.calls.length, 2);
});

test("ownership: another user's goal, foreign milestone or mismatched milestone return 404", async () => {
  const { authRepo, goalRepo, aiRequestRepo, provider, service, user, goal, milestone } = await setup();
  const other = await authRepo.createUser({ email: "bob@example.com", name: "Bob", passwordHash: "hash" });
  const otherGoal = goalRepo.seedGoal(other.id, { title: "Bob's goal" });
  const otherMilestone = goalRepo.seedMilestone(otherGoal.id, { title: "Bob's milestone" });

  for (const input of [
    { kind: "plan_goal", goalId: otherGoal.id },
    { kind: "suggest_habits", goalId: otherGoal.id },
    { kind: "break_down_milestone", goalId: otherGoal.id, milestoneId: otherMilestone.id },
    { kind: "break_down_milestone", goalId: otherGoal.id, milestoneId: milestone.id },
    { kind: "break_down_milestone", goalId: goal.id, milestoneId: otherMilestone.id },
    { kind: "break_down_milestone", goalId: goal.id, milestoneId: 99999 },
    { kind: "plan_goal", goalId: 99999 },
  ]) {
    await assert.rejects(
      service.suggest(user.id, input),
      (err) => err.statusCode === 404 && err.code === "not_found",
      JSON.stringify(input),
    );
  }
  assert.equal(provider.calls.length, 0);
  assert.equal(aiRequestRepo.rows.size, 0);
});

test("invalid provider output maps to 502 ai_invalid_output but usage is still logged", async () => {
  for (const text of ["not json at all", "[]", JSON.stringify({ milestones: "nope" }), JSON.stringify({})]) {
    const provider = createFakeAiProvider(() => ({ text, usage: USAGE }));
    const { service, aiRequestRepo, user, goal } = await setup({ provider });
    await assert.rejects(
      service.suggest(user.id, { kind: "plan_goal", goalId: goal.id }),
      (err) => {
        assert.equal(err.statusCode, 502);
        assert.equal(err.code, "ai_invalid_output");
        return true;
      },
      text,
    );
    const rows = [...aiRequestRepo.rows.values()];
    assert.equal(rows.length, 1);
    assert.equal(rows[0].inputTokens, 120);
    assert.equal(rows[0].outputTokens, 45);
  }
});

test("kill switch returns 503 ai_disabled without reading data or calling the provider", async () => {
  const provider = createFakeAiProvider(() => { throw new Error("must not be called"); });
  const { service, aiRequestRepo, user } = await setup({ provider, enabled: false });
  await assert.rejects(
    service.suggest(user.id, { kind: "plan_goal", goalId: 999 }),
    (err) => err.statusCode === 503 && err.code === "ai_disabled",
  );
  assert.equal(provider.calls.length, 0);
  assert.equal(aiRequestRepo.rows.size, 0);
});

test("unsupported kinds and malformed ids are rejected with 422 before any provider call", async () => {
  const { service, provider, user } = await setup();
  for (const input of [
    { kind: "unknown_kind", goalId: 1 },
    { kind: "plan_goal", goalId: 0 },
    { kind: "plan_goal" },
    { kind: "break_down_milestone", goalId: 1 },
  ]) {
    await assert.rejects(
      service.suggest(user.id, input),
      (err) => err.statusCode === 422 && err.code === "validation_error",
      JSON.stringify(input),
    );
  }
  assert.equal(provider.calls.length, 0);
});

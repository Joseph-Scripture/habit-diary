import { AppError } from "../lib/app-error.js";
import { notFound } from "../lib/input-rules.js";
import { AiProviderError } from "../lib/ai/provider.js";
import {
  AI_KINDS,
  AiOutputError,
  buildPrompt,
  normalizeSuggestions,
} from "../lib/ai/schemas.js";
import { logger } from "../config/logger.js";
import { runWithUserContext } from "../db/tenant-context.js";

const MINUTE_MS = 60 * 1000;
const DAY_MS = 24 * 60 * MINUTE_MS;
const BUDGET_ALERT_THRESHOLDS = [0.5, 0.8, 1];

function startOfUtcDay(date) {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
}

function startOfUtcMonth(date) {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1));
}

function round6(value) {
  return Math.round(value * 1_000_000) / 1_000_000;
}

function aiDisabled() {
  return new AppError({
    statusCode: 503,
    code: "ai_disabled",
    message: "AI suggestions are currently unavailable.",
  });
}

function aiUnavailable() {
  return new AppError({
    statusCode: 503,
    code: "ai_unavailable",
    message: "AI suggestions are temporarily unavailable. Please try again later.",
  });
}

function providerUnavailable() {
  return new AppError({
    statusCode: 503,
    code: "ai_provider_unavailable",
    message: "AI suggestions are temporarily unavailable. Please try again later.",
  });
}

function invalidOutput() {
  return new AppError({
    statusCode: 502,
    code: "ai_invalid_output",
    message: "The AI provider returned an invalid response. Please try again.",
  });
}

function rateLimited(retryAfterSeconds, window) {
  return new AppError({
    statusCode: 429,
    code: "ai_rate_limited",
    message: "Too many AI suggestion requests. Please try again later.",
    details: { window },
    headers: { "Retry-After": String(retryAfterSeconds) },
  });
}

/**
 * AI planning assistant orchestration (FR-AI-01..07, §7.2, BR-A7).
 *
 * - proposals only: nothing is written to goals/habits/tasks;
 * - every provider call is logged to ai_requests (failures with null usage);
 * - per-user rolling windows from ai_requests (minute + 24 h);
 * - global daily/monthly spend hard caps checked before the call;
 * - at most one in-flight request per user;
 * - the prompt carries only the chosen goal/milestone fields, never direct
 *   identifiers, journal bodies or check-in details;
 * - model output is schema-validated, length-capped and never trusted.
 */
export class AiService {
  constructor(
    aiRequestRepo,
    aiProvider,
    authRepo,
    goalRepo,
    {
      enabled = false,
      model,
      perMinuteLimit = 5,
      perDayLimit = 20,
      dailyBudgetUsd = 1,
      monthlyBudgetUsd = 10,
      priceInputPerMillion = 0,
      priceOutputPerMillion = 0,
      maxInputChars = 4000,
      maxOutputTokens = 1024,
    } = {},
    { now = () => new Date(), log = logger, db = null } = {},
  ) {
    this.aiRequestRepo = aiRequestRepo;
    this.aiProvider = aiProvider;
    this.authRepo = authRepo;
    this.goalRepo = goalRepo;
    this.enabled = enabled;
    this.model = model;
    this.perMinuteLimit = perMinuteLimit;
    this.perDayLimit = perDayLimit;
    this.dailyBudgetUsd = dailyBudgetUsd;
    this.monthlyBudgetUsd = monthlyBudgetUsd;
    this.priceInputPerMillion = priceInputPerMillion;
    this.priceOutputPerMillion = priceOutputPerMillion;
    this.maxInputChars = maxInputChars;
    this.maxOutputTokens = maxOutputTokens;
    this.now = now;
    this.log = log;
    this.db = db;
    this.inFlight = new Set();
    this.budgetAlertsLogged = new Set();
  }

  _computeCost(usage = {}) {
    const input = Number.isInteger(usage.inputTokens) ? usage.inputTokens : null;
    const output = Number.isInteger(usage.outputTokens) ? usage.outputTokens : null;
    if (input === null && output === null) return null;
    const cost = ((input ?? 0) / 1_000_000) * this.priceInputPerMillion
      + ((output ?? 0) / 1_000_000) * this.priceOutputPerMillion;
    return round6(cost);
  }

  async _checkBudget(userId) {
    const now = this.now();
    const dayKey = now.toISOString().slice(0, 10);
    const monthKey = dayKey.slice(0, 7);

    const [dailySpend, monthlySpend] = await Promise.all([
      this.aiRequestRepo.sumCostSince(startOfUtcDay(now)),
      this.aiRequestRepo.sumCostSince(startOfUtcMonth(now)),
    ]);

    for (const [scope, spend, budget, periodKey] of [
      ["daily", dailySpend, this.dailyBudgetUsd, `d:${dayKey}`],
      ["monthly", monthlySpend, this.monthlyBudgetUsd, `m:${monthKey}`],
    ]) {
      if (budget <= 0) continue;
      const ratio = spend / budget;
      if (ratio >= 1) {
        this._alertOnce(`${periodKey}:${scope}:100`, {
          scope,
          threshold: 100,
          spendUsd: round6(spend),
          budgetUsd: budget,
          userId,
        });
        throw aiUnavailable();
      }
      for (const threshold of BUDGET_ALERT_THRESHOLDS) {
        if (ratio >= threshold) {
          this._alertOnce(`${periodKey}:${scope}:${Math.round(threshold * 100)}`, {
            scope,
            threshold: Math.round(threshold * 100),
            spendUsd: round6(spend),
            budgetUsd: budget,
            userId,
          });
        }
      }
    }
  }

  _alertOnce(key, meta) {
    if (this.budgetAlertsLogged.has(key)) return;
    this.budgetAlertsLogged.add(key);
    this.log.warn("AI spend alert threshold reached", meta);
  }

  async _checkUserLimits(userId) {
    const now = this.now();
    const sinceMinute = new Date(now.getTime() - MINUTE_MS);
    const sinceDay = new Date(now.getTime() - DAY_MS);

    const minuteCount = await this.aiRequestRepo.countSince(userId, sinceMinute);
    if (minuteCount >= this.perMinuteLimit) throw rateLimited(60, "minute");

    const dayCount = await this.aiRequestRepo.countSince(userId, sinceDay);
    if (dayCount >= this.perDayLimit) throw rateLimited(3600, "day");
  }

  async _buildContext(userId, kind, { goalId, milestoneId }, locale) {
    const goal = await this.goalRepo.findGoalForUser(userId, goalId);
    if (!goal) throw notFound("Goal not found.");

    const goalContext = {
      title: goal.title,
      description: goal.description ?? null,
      year: goal.year,
    };

    if (kind === "break_down_milestone") {
      const milestone = await this.goalRepo.findMilestoneForOwner(userId, milestoneId);
      if (!milestone || milestone.goalId !== goal.id) throw notFound("Milestone not found.");
      return {
        goal: goalContext,
        milestone: {
          title: milestone.title,
          description: milestone.description ?? null,
          dueDate: milestone.dueDate ? new Date(milestone.dueDate).toISOString().slice(0, 10) : null,
        },
        locale,
      };
    }

    return { goal: goalContext, locale };
  }

  // Logging runs in its own short tenant transaction, outside any long call.
  _logCall(userId, row) {
    return runWithUserContext(this.db, userId, () => this.aiRequestRepo.logCall(row));
  }

  async suggest(userId, input = {}) {
    if (!this.enabled) throw aiDisabled();

    const { kind, goalId, milestoneId } = input;
    if (!AI_KINDS.includes(kind)) {
      throw new AppError({
        statusCode: 422,
        code: "validation_error",
        message: "The request contains invalid data.",
        details: { fieldErrors: { kind: [`kind must be one of: ${AI_KINDS.join(", ")}.`] } },
      });
    }
    if (!Number.isInteger(goalId) || goalId < 1) {
      throw new AppError({
        statusCode: 422,
        code: "validation_error",
        message: "The request contains invalid data.",
        details: { fieldErrors: { goalId: ["goalId must be a positive integer."] } },
      });
    }
    if (kind === "break_down_milestone" && (!Number.isInteger(milestoneId) || milestoneId < 1)) {
      throw new AppError({
        statusCode: 422,
        code: "validation_error",
        message: "The request contains invalid data.",
        details: { fieldErrors: { milestoneId: ["milestoneId must be a positive integer."] } },
      });
    }

    if (this.inFlight.has(userId)) {
      throw new AppError({
        statusCode: 409,
        code: "ai_request_in_progress",
        message: "An AI suggestion request is already in progress.",
      });
    }
    this.inFlight.add(userId);

    try {
      // Phase 1 — short tenant transaction: user/preferences, quota windows,
      // budget guard and minimal owned context. The provider is never called
      // inside this transaction (its timeout is longer than the DB tx budget).
      const prepared = await runWithUserContext(this.db, userId, async () => {
        const user = await this.authRepo.findUserById(userId);
        if (!user) throw notFound("User not found.");

        await this._checkUserLimits(userId);
        await this._checkBudget(userId);

        const locale = user.locale || "en";
        const context = await this._buildContext(userId, kind, { goalId, milestoneId }, locale);
        return { locale, context };
      });

      const prompt = buildPrompt(kind, prepared.context, {
        locale: prepared.locale,
        maxChars: this.maxInputChars,
      });

      // Phase 2 — provider call, outside any database transaction.
      let response;
      try {
        response = await this.aiProvider.suggest({
          kind,
          schema: prompt.schema,
          system: prompt.system,
          user: prompt.user,
          maxTokens: this.maxOutputTokens,
        });
      } catch (err) {
        // Failed provider call: one row with null usage/cost when unknown.
        await this._logCall(userId, {
          userId,
          kind,
          model: this.model,
          inputTokens: null,
          outputTokens: null,
          costUsd: null,
        });
        const code = err instanceof AiProviderError ? err.code : "unknown";
        this.log?.warn?.("AI provider call failed", { userId, kind, code });
        throw providerUnavailable();
      }

      const usage = response?.usage ?? {};
      const costUsd = this._computeCost(usage);

      // Phase 3 — short tenant transaction: log the call metadata.
      await this._logCall(userId, {
        userId,
        kind,
        model: usage.model ?? this.model,
        inputTokens: Number.isInteger(usage.inputTokens) ? usage.inputTokens : null,
        outputTokens: Number.isInteger(usage.outputTokens) ? usage.outputTokens : null,
        costUsd,
      });

      let parsed;
      try {
        parsed = JSON.parse(response?.text ?? "");
      } catch {
        throw invalidOutput();
      }

      let groups;
      try {
        groups = normalizeSuggestions(kind, parsed);
      } catch (err) {
        if (err instanceof AiOutputError) throw invalidOutput();
        throw err;
      }

      return { kind, suggestions: groups };
    } finally {
      this.inFlight.delete(userId);
    }
  }
}


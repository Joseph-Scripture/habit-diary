import { Router } from "express";
import { AiController } from "../../controllers/ai.controller.js";
import { authenticate } from "../../middlewares/authenticate.js";
import { validate, suggestAiRules } from "../../middlewares/validate.js";

export function createAiRouter(aiService, limiters) {
  const router = Router();
  const ctrl = new AiController(aiService);

  router.use(authenticate);

  /**
   * @openapi
   * /v1/ai/suggestions:
   *   post:
   *     tags: [AI]
   *     summary: Request AI planning suggestions (proposals only)
   *     description: >-
   *       Asks the configured AI provider for structured planning suggestions for a goal
   *       or milestone. Returns proposals only: nothing is saved until the client creates
   *       the accepted items through the normal goals, milestones, tasks and habits
   *       endpoints. Only the chosen kind's minimal context is sent (goal title,
   *       description and year, plus milestone fields for `break_down_milestone`); email,
   *       name, journal bodies and check-in details are never transmitted. Per-user
   *       limits (5 per minute, 20 per rolling 24 hours by default) and stricter HTTP
   *       edge limits (per user, per IP and global per minute/day) return `429
   *       ai_rate_limited` with `Retry-After`; the kill switch, global spend cap or a
   *       provider outage return `503` with a clear message. Model output is
   *       schema-validated, length-capped and treated as untrusted text (`502
   *       ai_invalid_output` when unusable).
   *     operationId: requestAiSuggestions
   *     security:
   *       - sessionCookie: []
   *     requestBody:
   *       required: true
   *       content:
   *         application/json:
   *           schema:
   *             $ref: '#/components/schemas/AiSuggestionRequest'
   *           examples:
   *             planGoal:
   *               summary: Plan a goal
   *               value: { kind: plan_goal, goalId: 1 }
   *             breakDownMilestone:
   *               summary: Break down a milestone
   *               value: { kind: break_down_milestone, goalId: 1, milestoneId: 4 }
   *             suggestHabits:
   *               summary: Suggest habits for a goal
   *               value: { kind: suggest_habits, goalId: 1 }
   *     responses:
   *       200:
   *         description: Structured suggestions as proposals (never persisted).
   *         content:
   *           application/json:
   *             schema:
   *               $ref: '#/components/schemas/AiSuggestionsResponse'
   *             examples:
   *               planGoal:
   *                 summary: Goal plan proposals
   *                 value:
   *                   kind: plan_goal
   *                   suggestions:
   *                     milestones:
   *                       - title: Run a half marathon
   *                         description: Build up to 21 km by the end of the year.
   *                     habits:
   *                       - title: Morning run
   *                         unit: km
   *                         targetAmount: 5
   *                         timesPerWeek: 3
   *       401:
   *         $ref: '#/components/responses/Unauthenticated'
   *       403:
   *         $ref: '#/components/responses/CsrfRejected'
   *       409:
   *         description: Another AI suggestion request is already in progress for this account.
   *         content:
   *           application/json:
   *             schema: { $ref: '#/components/schemas/Error' }
   *             example:
   *               error: { code: ai_request_in_progress, message: An AI suggestion request is already in progress. }
   *       415:
   *         $ref: '#/components/responses/UnsupportedMediaType'
   *       422:
   *         $ref: '#/components/responses/ValidationError'
   *       429:
   *         description: Per-user AI request limit exceeded (or the general API limit). Retry after the seconds in `Retry-After`.
   *         headers:
   *           Retry-After: { description: Seconds to wait before retrying., schema: { type: integer, example: 60 } }
   *         content:
   *           application/json:
   *             schema: { $ref: '#/components/schemas/Error' }
   *             example:
   *               error:
   *                 code: ai_rate_limited
   *                 message: Too many AI suggestion requests. Please try again later.
   *                 details: { window: minute }
   *       502:
   *         description: The AI provider returned output that could not be validated.
   *         content:
   *           application/json:
   *             schema: { $ref: '#/components/schemas/Error' }
   *             example:
   *               error:
   *                 code: ai_invalid_output
   *                 message: The AI provider returned an invalid response. Please try again.
   *       503:
   *         description: AI suggestions are disabled (kill switch), the global spend cap is reached, or the provider is unavailable.
   *         content:
   *           application/json:
   *             schema: { $ref: '#/components/schemas/Error' }
   *             example:
   *               error: { code: ai_disabled, message: AI suggestions are currently unavailable. }
   */
  router.post(
    "/suggestions",
    validate(...suggestAiRules),
    limiters.aiUserMinute,
    limiters.aiUserDay,
    ctrl.suggest,
  );

  return router;
}

import { Router } from "express";
import { AnalyticsController } from "../../controllers/analytics.controller.js";
import { authenticate } from "../../middlewares/authenticate.js";
import { validate, getInsightsRules } from "../../middlewares/validate.js";

export function createInsightsRouter(analyticsService) {
  const router = Router();
  const ctrl = new AnalyticsController(analyticsService);

  router.use(authenticate);

  /**
   * @openapi
   * /v1/insights:
   *   get:
   *     tags: [Insights]
   *     summary: Get habit analytics, heatmap, streaks and goal progress
   *     description: >-
   *       Returns derived analytics for the signed-in user's local diary day.
   *       `range` controls the reporting window: `30d` (daily buckets), `90d`
   *       (weekly buckets) or `12m` (monthly buckets). Planned counts are based
   *       on active schedule opportunities (paused, archived and pre-start days
   *       are excluded); completion rate is `done / (done + missed + skipped)`.
   *     operationId: getInsights
   *     security:
   *       - sessionCookie: []
   *     parameters:
   *       - in: query
   *         name: range
   *         required: false
   *         schema:
   *           type: string
   *           enum: [30d, 90d, 12m]
   *           default: 30d
   *     responses:
   *       200:
   *         description: Analytics snapshot.
   *       401:
   *         $ref: '#/components/responses/Unauthenticated'
   *       422:
   *         $ref: '#/components/responses/ValidationError'
   *       429:
   *         $ref: '#/components/responses/RateLimited'
   */
  router.get("/", validate(...getInsightsRules), ctrl.getInsights);

  return router;
}

import { Router } from "express";
import { TodayController } from "../../controllers/today.controller.js";
import { authenticate } from "../../middlewares/authenticate.js";

export function createTodayRouter(habitService) {
  const router = Router();
  const ctrl = new TodayController(habitService);

  router.use(authenticate);

  /**
   * @openapi
   * /v1/today:
   *   get:
   *     tags: [Today]
   *     summary: Get the Today view for the current diary day
   *     description: >-
   *       Aggregate read model for the signed-in user's current diary day (03:00 local
   *       rollover in the user's stored timezone). Returns active, non-paused habits that
   *       are expected today, each with its applicable schedule version, today's check-in
   *       (or null), and the current month's skip budget (`used`, `limit`, `remaining`).
   *       Archived habits, habits under archived goals and habits paused today are
   *       excluded. Future extensions add due tasks, the journal entry and highlights.
   *     operationId: getToday
   *     security:
   *       - sessionCookie: []
   *     responses:
   *       200:
   *         description: The current diary day and expected habits.
   *         content:
   *           application/json:
   *             schema:
   *               $ref: '#/components/schemas/TodayResponse'
   *       401:
   *         $ref: '#/components/responses/Unauthenticated'
   *       404:
   *         $ref: '#/components/responses/NotFound'
   *       429:
   *         $ref: '#/components/responses/RateLimited'
   */
  router.get("/", ctrl.getToday);

  return router;
}

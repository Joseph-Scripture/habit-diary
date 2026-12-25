import { Router } from "express";
import { TodayController } from "../../controllers/today.controller.js";
import { authenticate } from "../../middlewares/authenticate.js";

export function createTodayRouter(todayService) {
  const router = Router();
  const ctrl = new TodayController(todayService);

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
   *       excluded. Also returns open tasks due today or overdue (earliest due date
   *       first), today's journal entry (or null), and progress highlights: milestone
   *       counts with overdue/due-today/upcoming incomplete milestones (up to 5 each)
   *       under active goals, plus expected/done/skipped habit counts for today.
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

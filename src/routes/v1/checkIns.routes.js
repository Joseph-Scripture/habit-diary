import { Router } from "express";
import { HabitController } from "../../controllers/habit.controller.js";
import { authenticate } from "../../middlewares/authenticate.js";
import {
  validate,
  getCheckInRules,
  upsertCheckInByDayRules,
  deleteCheckInRules,
} from "../../middlewares/validate.js";

export function createCheckInsRouter(habitService) {
  const router = Router();
  const ctrl = new HabitController(habitService);

  router.use(authenticate);

  /**
   * @openapi
   * /v1/check-ins/{habitId}/{day}:
   *   get:
   *     tags: [Habits]
   *     summary: Get one check-in by habit and day
   *     description: >-
   *       Returns the single check-in for the signed-in user's habit on the given
   *       calendar day, or `404 not_found` when the day is not recorded.
   *     operationId: getHabitCheckIn
   *     security:
   *       - sessionCookie: []
   *     parameters:
   *       - $ref: '#/components/parameters/CheckInHabitId'
   *       - $ref: '#/components/parameters/CheckInDay'
   *     responses:
   *       200:
   *         description: The check-in.
   *         content:
   *           application/json:
   *             schema:
   *               $ref: '#/components/schemas/CheckInResponse'
   *       401:
   *         $ref: '#/components/responses/Unauthenticated'
   *       404:
   *         $ref: '#/components/responses/NotFound'
   *       422:
   *         $ref: '#/components/responses/ValidationError'
   *       429:
   *         $ref: '#/components/responses/RateLimited'
   *   put:
   *     tags: [Habits]
   *     summary: Record or update a check-in for a day
   *     description: >-
   *       Idempotent upsert for `(habit, day)`. The path day is authoritative. The date
   *       must not be before the habit start date (`422 checkin_before_start`) or after
   *       the current diary day (`422 checkin_in_future`). Measurable habits require a
   *       positive amount with at most 2 decimals for `done` (`422 amount_required` /
   *       `invalid_amount`) and no amount for `skipped`; yes/no habits require no amount
   *       (`422 amount_not_allowed`). Skipped writes respect the monthly budget
   *       (`409 skip_budget_exhausted` with `remaining` and other details). New
   *       check-ins on archived habits or habits under archived goals return
   *       `409 habit_archived` / `goal_archived`; existing check-ins stay editable.
   *     operationId: upsertHabitCheckInByDay
   *     security:
   *       - sessionCookie: []
   *     parameters:
   *       - $ref: '#/components/parameters/CheckInHabitId'
   *       - $ref: '#/components/parameters/CheckInDay'
   *     requestBody:
   *       required: true
   *       content:
   *         application/json:
   *           schema:
   *             $ref: '#/components/schemas/UpsertCheckInRequest'
   *           example:
   *             status: skipped
   *     responses:
   *       200:
   *         description: Saved check-in (created or updated).
   *         content:
   *           application/json:
   *             schema:
   *               $ref: '#/components/schemas/CheckInResponse'
   *       401:
   *         $ref: '#/components/responses/Unauthenticated'
   *       403:
   *         $ref: '#/components/responses/CsrfRejected'
   *       404:
   *         $ref: '#/components/responses/NotFound'
   *       409:
   *         description: Archived habit/goal or skip budget exhausted.
   *         content:
   *           application/json:
   *             schema:
   *               $ref: '#/components/schemas/Error'
   *       415:
   *         $ref: '#/components/responses/UnsupportedMediaType'
   *       422:
   *         $ref: '#/components/responses/ValidationError'
   *       429:
   *         $ref: '#/components/responses/RateLimited'
   *   delete:
   *     tags: [Habits]
   *     summary: Clear a check-in
   *     description: Deletes a recorded check-in, returning the day to not recorded. The day remains editable subject to the same rules if recorded again.
   *     operationId: deleteHabitCheckIn
   *     security:
   *       - sessionCookie: []
   *     parameters:
   *       - $ref: '#/components/parameters/CheckInHabitId'
   *       - $ref: '#/components/parameters/CheckInDay'
   *     responses:
   *       200:
   *         description: Check-in deleted.
   *         content:
   *           application/json:
   *             schema:
   *               $ref: '#/components/schemas/MessageResponse'
   *             example:
   *               message: Check-in deleted.
   *       401:
   *         $ref: '#/components/responses/Unauthenticated'
   *       403:
   *         $ref: '#/components/responses/CsrfRejected'
   *       404:
   *         $ref: '#/components/responses/NotFound'
   *       422:
   *         $ref: '#/components/responses/ValidationError'
   *       429:
   *         $ref: '#/components/responses/RateLimited'
   */
  router.get("/:habitId/:day", validate(...getCheckInRules), ctrl.getCheckIn);
  router.put("/:habitId/:day", validate(...upsertCheckInByDayRules), ctrl.upsertCheckIn);
  router.delete("/:habitId/:day", validate(...deleteCheckInRules), ctrl.deleteCheckIn);

  return router;
}

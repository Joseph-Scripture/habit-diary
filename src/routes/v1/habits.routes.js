import { Router } from "express";
import { HabitController } from "../../controllers/habit.controller.js";
import { authenticate } from "../../middlewares/authenticate.js";
import {
  validate,
  listHabitsRules,
  createHabitRules,
  getHabitRules,
  updateHabitRules,
  deleteHabitRules,
  updateHabitMonthRules,
} from "../../middlewares/validate.js";

export function createHabitsRouter(habitService) {
  const router = Router();
  const ctrl = new HabitController(habitService);

  router.use(authenticate);

  /**
   * @openapi
   * /v1/habits:
   *   get:
   *     tags: [Habits]
   *     summary: List the signed-in user's active habits
   *     description: >-
   *       Returns the signed-in user's active habits (not archived and not under an
   *       archived goal) ordered by creation time. Paused habits are still active and
   *       are included. Use this after sign-in to check whether the user has any
   *       habits to display; an empty `habits` array means the user has none yet.
   *       Each habit includes its current schedule and all monthly plan entries with
   *       completion timestamps. Pass `includeArchived=true` to include archived
   *       habits (and habits under archived goals).
   *     operationId: listHabits
   *     security:
   *       - sessionCookie: []
   *     parameters:
   *       - in: query
   *         name: includeArchived
   *         required: false
   *         schema:
   *           type: string
   *           enum: ["true", "false"]
   *           default: "false"
   *         description: Set to `true` to include archived habits.
   *     responses:
   *       200:
   *         description: The user's habits.
   *         content:
   *           application/json:
   *             schema:
   *               $ref: '#/components/schemas/HabitListResponse'
   *       401:
   *         $ref: '#/components/responses/Unauthenticated'
   *       422:
   *         $ref: '#/components/responses/ValidationError'
   *       429:
   *         $ref: '#/components/responses/RateLimited'
   *   post:
   *     tags: [Habits]
   *     summary: Create a habit with its first schedule and monthly plan
   *     description: >-
   *       Creates a habit, its first schedule version and the user-chosen number of
   *       consecutive monthly plan entries (1–12, each with a description) atomically.
   *       Months start at the user's current diary month (03:00 local rollover).
   *       If `goalId` is omitted, a hidden default goal for the user's current diary
   *       year is reused or created automatically. If `goalId` is supplied, the goal
   *       must belong to the user and must not be archived. `milestoneId` requires
   *       `goalId` and must belong to that goal. The schedule defaults to starting on
   *       the user's current diary day, 7 times per week, 2 skips per month, not paused,
   *       and a yes/no habit unless both `unit` and `targetAmount` are provided.
   *     operationId: createHabit
   *     security:
   *       - sessionCookie: []
   *     requestBody:
   *       required: true
   *       content:
   *         application/json:
   *           schema:
   *             $ref: '#/components/schemas/CreateHabitRequest'
   *           example:
   *             title: Morning run
   *             schedule:
   *               timesPerWeek: 3
   *               unit: km
   *               targetAmount: 5
   *               skipsPerMonth: 2
   *             months:
   *               - description: Build the routine
   *               - description: Run 5 km three times a week
   *               - description: Complete a 10 km run
   *     responses:
   *       201:
   *         description: Habit created with its first schedule and monthly plan.
   *         content:
   *           application/json:
   *             schema:
   *               $ref: '#/components/schemas/HabitResponse'
   *       401:
   *         $ref: '#/components/responses/Unauthenticated'
   *       403:
   *         $ref: '#/components/responses/CsrfRejected'
   *       404:
   *         $ref: '#/components/responses/NotFound'
   *       415:
   *         $ref: '#/components/responses/UnsupportedMediaType'
   *       422:
   *         $ref: '#/components/responses/ValidationError'
   *       429:
   *         $ref: '#/components/responses/RateLimited'
   */
  router.get("/", validate(...listHabitsRules), ctrl.list);
  router.post("/", validate(...createHabitRules), ctrl.create);

  /**
   * @openapi
   * /v1/habits/{id}:
   *   get:
   *     tags: [Habits]
   *     summary: Get a habit with its schedule and monthly plan
   *     description: >-
   *       Returns one habit owned by the signed-in user, including its goal, linked
   *       milestone (with description when set), full schedule-version history and
   *       monthly plan entries in month order.
   *     operationId: getHabit
   *     security:
   *       - sessionCookie: []
   *     parameters:
   *       - $ref: '#/components/parameters/HabitId'
   *     responses:
   *       200:
   *         description: The habit.
   *         content:
   *           application/json:
   *             schema:
   *               $ref: '#/components/schemas/HabitResponse'
   *       401:
   *         $ref: '#/components/responses/Unauthenticated'
   *       404:
   *         $ref: '#/components/responses/NotFound'
   *       422:
   *         $ref: '#/components/responses/ValidationError'
   *       429:
   *         $ref: '#/components/responses/RateLimited'
   *   patch:
   *     tags: [Habits]
   *     summary: Update, archive or unarchive a habit
   *     description: >-
   *       Partially updates a habit's title and/or archived state. At least one of
   *       `title` or `archived` is required. Archiving sets `archivedAt` if unset;
   *       unarchiving clears it. Archived habits are hidden from the active list.
   *     operationId: updateHabit
   *     security:
   *       - sessionCookie: []
   *     parameters:
   *       - $ref: '#/components/parameters/HabitId'
   *     requestBody:
   *       required: true
   *       content:
   *         application/json:
   *           schema:
   *             $ref: '#/components/schemas/UpdateHabitRequest'
   *     responses:
   *       200:
   *         description: Habit updated.
   *         content:
   *           application/json:
   *             schema:
   *               $ref: '#/components/schemas/HabitResponse'
   *       401:
   *         $ref: '#/components/responses/Unauthenticated'
   *       403:
   *         $ref: '#/components/responses/CsrfRejected'
   *       404:
   *         $ref: '#/components/responses/NotFound'
   *       415:
   *         $ref: '#/components/responses/UnsupportedMediaType'
   *       422:
   *         $ref: '#/components/responses/ValidationError'
   *       429:
   *         $ref: '#/components/responses/RateLimited'
   *   delete:
   *     tags: [Habits]
   *     summary: Delete a habit and its history
   *     description: >-
   *       Permanently deletes a habit owned by the signed-in user. Schedules, monthly
   *       plan entries and check-ins cascade; this is irreversible.
   *     operationId: deleteHabit
   *     security:
   *       - sessionCookie: []
   *     parameters:
   *       - $ref: '#/components/parameters/HabitId'
   *     responses:
   *       200:
   *         description: Habit deleted.
   *         content:
   *           application/json:
   *             schema:
   *               $ref: '#/components/schemas/MessageResponse'
   *             example:
   *               message: Habit deleted.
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
  router.get("/:id", validate(...getHabitRules), ctrl.get);
  router.patch("/:id", validate(...updateHabitRules), ctrl.update);
  router.delete("/:id", validate(...deleteHabitRules), ctrl.remove);

  /**
   * @openapi
   * /v1/habits/{habitId}/months/{monthId}:
   *   patch:
   *     tags: [Habits]
   *     summary: Update or complete a monthly plan entry
   *     description: >-
   *       Updates the description and/or completion state of one monthly plan entry
   *       belonging to a habit owned by the signed-in user. At least one of
   *       `description` or `completed` is required. Setting `completed: true` fills
   *       `completedAt` if empty (preserving an existing timestamp); `false` clears it.
   *     operationId: updateHabitMonth
   *     security:
   *       - sessionCookie: []
   *     parameters:
   *       - in: path
   *         name: habitId
   *         required: true
   *         schema:
   *           type: integer
   *           minimum: 1
   *       - in: path
   *         name: monthId
   *         required: true
   *         schema:
   *           type: integer
   *           minimum: 1
   *     requestBody:
   *       required: true
   *       content:
   *         application/json:
   *           schema:
   *             $ref: '#/components/schemas/UpdateHabitMonthRequest'
   *     responses:
   *       200:
   *         description: Monthly plan entry updated.
   *         content:
   *           application/json:
   *             schema:
   *               $ref: '#/components/schemas/HabitMonthResponse'
   *       401:
   *         $ref: '#/components/responses/Unauthenticated'
   *       403:
   *         $ref: '#/components/responses/CsrfRejected'
   *       404:
   *         $ref: '#/components/responses/NotFound'
   *       415:
   *         $ref: '#/components/responses/UnsupportedMediaType'
   *       422:
   *         $ref: '#/components/responses/ValidationError'
   *       429:
   *         $ref: '#/components/responses/RateLimited'
   */
  router.patch(
    "/:habitId/months/:monthId",
    validate(...updateHabitMonthRules),
    ctrl.updateMonth,
  );

  return router;
}

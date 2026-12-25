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
  listSchedulesRules,
  addScheduleVersionRules,
  getEffectiveScheduleRules,
  updateTodayScheduleRules,
  listCheckInsRules,
  upsertCheckInRules,
  getHabitProgressRules,
  getHabitCalendarRules,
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

  /**
   * @openapi
   * /v1/habits/{id}/schedules:
   *   get:
   *     tags: [Habits]
   *     summary: List a habit's schedule versions
   *     description: >-
   *       Returns every schedule version of a habit owned by the signed-in user,
   *       newest effective date first. Past versions are immutable; a change to the
   *       routine is stored as a new version rather than an edit.
   *     operationId: listHabitSchedules
   *     security:
   *       - sessionCookie: []
   *     parameters:
   *       - $ref: '#/components/parameters/HabitId'
   *     responses:
   *       200:
   *         description: Schedule versions, newest first.
   *         content:
   *           application/json:
   *             schema:
   *               $ref: '#/components/schemas/ScheduleListResponse'
   *       401:
   *         $ref: '#/components/responses/Unauthenticated'
   *       404:
   *         $ref: '#/components/responses/NotFound'
   *       422:
   *         $ref: '#/components/responses/ValidationError'
   *       429:
   *         $ref: '#/components/responses/RateLimited'
   *   post:
   *     tags: [Habits]
   *     summary: Add a new schedule version
   *     description: >-
   *       Appends a schedule version effective on or after the user's current diary
   *       day (`effectiveFrom` defaults to today). The unit (or the yes/no nature of
   *       the habit) is immutable for the lifetime of the habit; any other field
   *       defaults to the newest existing version when omitted. Archived habits and
   *       habits under archived goals cannot be scheduled (`409 habit_archived` /
   *       `goal_archived`). A duplicate effective date returns `409 schedule_exists`;
   *       a past effective date returns `422 schedule_effective_in_past`; changing
   *       the unit returns `422 unit_immutable`.
   *     operationId: addHabitScheduleVersion
   *     security:
   *       - sessionCookie: []
   *     parameters:
   *       - $ref: '#/components/parameters/HabitId'
   *     requestBody:
   *       required: true
   *       content:
   *         application/json:
   *           schema:
   *             $ref: '#/components/schemas/CreateScheduleRequest'
   *           example:
   *             effectiveFrom: "2026-12-28"
   *             timesPerWeek: 4
   *             paused: false
   *     responses:
   *       201:
   *         description: Schedule version created.
   *         content:
   *           application/json:
   *             schema:
   *               $ref: '#/components/schemas/ScheduleResponse'
   *       401:
   *         $ref: '#/components/responses/Unauthenticated'
   *       403:
   *         $ref: '#/components/responses/CsrfRejected'
   *       404:
   *         $ref: '#/components/responses/NotFound'
   *       409:
   *         description: Archived habit/goal or duplicate effective date.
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
   */
  router.get("/:id/schedules", validate(...listSchedulesRules), ctrl.listSchedules);
  router.post("/:id/schedules", validate(...addScheduleVersionRules), ctrl.addSchedule);

  /**
   * @openapi
   * /v1/habits/{id}/schedules/effective:
   *   get:
   *     tags: [Habits]
   *     summary: Get the schedule version applicable on a day
   *     description: >-
   *       Returns the schedule version with the greatest `effectiveFrom` less than or
   *       equal to `day` (default: the user's current diary day). `schedule` is null
   *       when the day is before the habit's start date. Use this to preview future
   *       pauses or routine changes.
   *     operationId: getEffectiveHabitSchedule
   *     security:
   *       - sessionCookie: []
   *     parameters:
   *       - $ref: '#/components/parameters/HabitId'
   *       - in: query
   *         name: day
   *         required: false
   *         schema:
   *           type: string
   *           format: date
   *         description: Calendar day to resolve; defaults to the current diary day.
   *     responses:
   *       200:
   *         description: The applicable schedule (or null before the start date).
   *         content:
   *           application/json:
   *             schema:
   *               $ref: '#/components/schemas/EffectiveScheduleResponse'
   *       401:
   *         $ref: '#/components/responses/Unauthenticated'
   *       404:
   *         $ref: '#/components/responses/NotFound'
   *       422:
   *         $ref: '#/components/responses/ValidationError'
   *       429:
   *         $ref: '#/components/responses/RateLimited'
   */
  router.get(
    "/:id/schedules/effective",
    validate(...getEffectiveScheduleRules),
    ctrl.getEffectiveSchedule,
  );

  /**
   * @openapi
   * /v1/habits/{id}/schedules/{effectiveFrom}:
   *   patch:
   *     tags: [Habits]
   *     summary: Correct today's schedule version in place
   *     description: >-
   *       Corrects the schedule version whose effective date equals the user's current
   *       diary day while that day is still current. Past versions are read-only
   *       (`422 schedule_effective_in_past`) and future versions must be added as a new
   *       version (`422 schedule_not_editable`). At least one of `timesPerWeek`, `unit`,
   *       `targetAmount`, `skipsPerMonth` or `paused` is required; the unit remains
   *       immutable (`422 unit_immutable`).
   *     operationId: updateTodayHabitSchedule
   *     security:
   *       - sessionCookie: []
   *     parameters:
   *       - $ref: '#/components/parameters/HabitId'
   *       - in: path
   *         name: effectiveFrom
   *         required: true
   *         schema:
   *           type: string
   *           format: date
   *         description: Effective date of the version to correct; must equal the current diary day.
   *     requestBody:
   *       required: true
   *       content:
   *         application/json:
   *           schema:
   *             $ref: '#/components/schemas/UpdateScheduleRequest'
   *     responses:
   *       200:
   *         description: Schedule version updated in place.
   *         content:
   *           application/json:
   *             schema:
   *               $ref: '#/components/schemas/ScheduleResponse'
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
    "/:id/schedules/:effectiveFrom",
    validate(...updateTodayScheduleRules),
    ctrl.updateSchedule,
  );

  /**
   * @openapi
   * /v1/habits/{id}/progress:
   *   get:
   *     tags: [Habits]
   *     summary: Get computed progress and streak for a habit
   *     description: >-
   *       Derives progress from the habit's schedule versions, check-ins and archive
   *       boundaries as of the signed-in user's current diary day (03:00 local
   *       rollover). `month` defaults to the current diary month. Daily-target
   *       habits (`timesPerWeek = 7`) count consecutive satisfied days where a day is
   *       done or skipped; weekly-target habits (`timesPerWeek < 7`) use ISO weeks
   *       (Monday–Sunday), remove paused/skipped days from that week's expectations,
   *       and require at least N done days (or all remaining expected days when fewer
   *       than N remain). Today without a check-in is pending, not missed, and does
   *       not reset a streak; an unrecorded expected past day is missed. The response
   *       includes the definition actually applied. Archived periods and paused days
   *       are excluded from expectations. Another user's habit returns `404`.
   *     operationId: getHabitProgress
   *     security:
   *       - sessionCookie: []
   *     parameters:
   *       - $ref: '#/components/parameters/HabitId'
   *       - in: query
   *         name: month
   *         required: false
   *         schema: { type: string, pattern: '^\\d{4}-\\d{2}$', example: "2026-12" }
   *         description: Calendar month to summarize in YYYY-MM; defaults to the current diary month.
   *     responses:
   *       200:
   *         description: Computed streak and progress counts.
   *         content:
   *           application/json:
   *             schema:
   *               $ref: '#/components/schemas/HabitProgressResponse'
   *       401:
   *         $ref: '#/components/responses/Unauthenticated'
   *       404:
   *         $ref: '#/components/responses/NotFound'
   *       422:
   *         $ref: '#/components/responses/ValidationError'
   *       429:
   *         $ref: '#/components/responses/RateLimited'
   */
  router.get("/:id/progress", validate(...getHabitProgressRules), ctrl.getProgress);

  /**
   * @openapi
   * /v1/habits/{id}/calendar:
   *   get:
   *     tags: [Habits]
   *     summary: Get a habit's check-in calendar for a month
   *     description: >-
   *       Returns every calendar day of `month` (defaults to the current diary month)
   *       with the state derived from the schedule version in force on that day:
   *       `done`, `skipped`, `missed` (expected past day without a check-in),
   *       `pending` (expected today without a check-in yet), `paused`, `future`,
   *       `before_start`, or `archived`. Paused days may still carry an optional
   *       check-in, exposed via `checkIn`. Future days are never marked missed.
   *       Another user's habit returns `404`.
   *     operationId: getHabitCalendar
   *     security:
   *       - sessionCookie: []
   *     parameters:
   *       - $ref: '#/components/parameters/HabitId'
   *       - in: query
   *         name: month
   *         required: false
   *         schema: { type: string, pattern: '^\\d{4}-\\d{2}$', example: "2026-12" }
   *         description: Calendar month in YYYY-MM; defaults to the current diary month.
   *     responses:
   *       200:
   *         description: Calendar days for the month.
   *         content:
   *           application/json:
   *             schema:
   *               $ref: '#/components/schemas/HabitCalendarResponse'
   *       401:
   *         $ref: '#/components/responses/Unauthenticated'
   *       404:
   *         $ref: '#/components/responses/NotFound'
   *       422:
   *         $ref: '#/components/responses/ValidationError'
   *       429:
   *         $ref: '#/components/responses/RateLimited'
   */
  router.get("/:id/calendar", validate(...getHabitCalendarRules), ctrl.getCalendar);

  /**
   * @openapi
   * /v1/habits/{id}/check-ins:
   *   get:
   *     tags: [Habits]
   *     summary: List a habit's check-ins for a date range
   *     description: >-
   *       Lists check-ins of a habit owned by the signed-in user between `from` and
   *       `to` inclusive, oldest day first, together with the skip budget for the month
   *       of `from` (used, limit and remaining skips). Defaults to the current diary
   *       month; ranges are bounded to 366 days. Pass a month range for calendar views.
   *     operationId: listHabitCheckIns
   *     security:
   *       - sessionCookie: []
   *     parameters:
   *       - $ref: '#/components/parameters/HabitId'
   *       - in: query
   *         name: from
   *         required: false
   *         schema:
   *           type: string
   *           format: date
   *       - in: query
   *         name: to
   *         required: false
   *         schema:
   *           type: string
   *           format: date
   *     responses:
   *       200:
   *         description: Check-ins and skip budget for the month of `from`.
   *         content:
   *           application/json:
   *             schema:
   *               $ref: '#/components/schemas/CheckInListResponse'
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
   *     summary: Record or update today's check-in (default day)
   *     description: >-
   *       Idempotent upsert keyed by (habit, day). `day` defaults to the user's current
   *       diary day; an earlier day backfills. `createdAt` is preserved on update.
   *       Measurable habits require a positive amount (max 2 decimals) when `done` and
   *       no amount when `skipped`; yes/no habits require no amount. New check-ins are
   *       rejected for archived habits or archived goals (`409 habit_archived` /
   *       `goal_archived`), while existing check-ins remain editable. Skipped writes
   *       beyond the monthly budget return `409 skip_budget_exhausted` with details
   *       (`limit`, `used`, `remaining`, `month`).
   *     operationId: upsertHabitCheckIn
   *     security:
   *       - sessionCookie: []
   *     parameters:
   *       - $ref: '#/components/parameters/HabitId'
   *     requestBody:
   *       required: true
   *       content:
   *         application/json:
   *           schema:
   *             $ref: '#/components/schemas/UpsertCheckInRequest'
   *           example:
   *             status: done
   *             amount: 5
   *     responses:
   *       200:
   *         description: Saved check-in.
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
   */
  router.get("/:id/check-ins", validate(...listCheckInsRules), ctrl.listCheckIns);
  router.put("/:id/check-ins", validate(...upsertCheckInRules), ctrl.upsertCheckIn);

  return router;
}

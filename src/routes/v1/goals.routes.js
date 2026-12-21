import { Router } from "express";
import { GoalController } from "../../controllers/goal.controller.js";
import { MilestoneController } from "../../controllers/milestone.controller.js";
import { TaskController } from "../../controllers/task.controller.js";
import { authenticate } from "../../middlewares/authenticate.js";
import {
  validate,
  listGoalsRules,
  createGoalRules,
  getGoalRules,
  updateGoalRules,
  deleteGoalRules,
  listMilestonesRules,
  createMilestoneRules,
  reorderMilestonesRules,
  listTasksRules,
  createTaskRules,
} from "../../middlewares/validate.js";

export function createGoalsRouter(goalService, milestoneService, taskService) {
  const router = Router();
  const goals = new GoalController(goalService);
  const milestones = new MilestoneController(milestoneService);
  const tasks = new TaskController(taskService);

  router.use(authenticate);

  /**
   * @openapi
   * /v1/goals:
   *   get:
   *     tags: [Goals]
   *     summary: List the signed-in user's goals
   *     description: >-
   *       Returns the user's visible goals (the hidden per-year default goal is
   *       excluded), filtered by `year` and archived state. Defaults to active goals;
   *       pass `archived=true` for archived ones. Ordered by archived-at-null-first,
   *       then year descending, then creation order. Each card includes counts for
   *       milestones, habits, tasks, check-ins and schedule versions. Paginated with
   *       `{ items, nextCursor }` (limit default 20, max 100; pass `cursor` from the
   *       previous response for the next page).
   *     operationId: listGoals
   *     security:
   *       - sessionCookie: []
   *     parameters:
   *       - in: query
   *         name: year
   *         required: false
   *         schema: { type: integer, minimum: 2026, maximum: 2100 }
   *       - in: query
   *         name: archived
   *         required: false
   *         schema: { type: string, enum: ["true", "false"], default: "false" }
   *       - $ref: '#/components/parameters/Limit'
   *       - $ref: '#/components/parameters/Cursor'
   *     responses:
   *       200:
   *         description: A page of goals with child counts.
   *         content:
   *           application/json:
   *             schema:
   *               $ref: '#/components/schemas/GoalListResponse'
   *       401:
   *         $ref: '#/components/responses/Unauthenticated'
   *       422:
   *         $ref: '#/components/responses/ValidationError'
   *       429:
   *         $ref: '#/components/responses/RateLimited'
   *   post:
   *     tags: [Goals]
   *     summary: Create a goal
   *     description: >-
   *       Creates a goal with a trimmed title (1–200 characters), optional
   *       description (up to 2,000 characters; blank or null stores null) and year
   *       between 2026 and 2100 inclusive. If `year` is omitted it defaults to the
   *       year of the user's current diary day. The goal is created active with zero
   *       counts and no children.
   *     operationId: createGoal
   *     security:
   *       - sessionCookie: []
   *     requestBody:
   *       required: true
   *       content:
   *         application/json:
   *           schema:
   *             $ref: '#/components/schemas/CreateGoalRequest'
   *           example:
   *             title: Read more books
   *             description: One book a month with short notes
   *             year: 2026
   *     responses:
   *       201:
   *         description: Goal created.
   *         content:
   *           application/json:
   *             schema:
   *               $ref: '#/components/schemas/GoalResponse'
   *       401:
   *         $ref: '#/components/responses/Unauthenticated'
   *       403:
   *         $ref: '#/components/responses/CsrfRejected'
   *       415:
   *         $ref: '#/components/responses/UnsupportedMediaType'
   *       422:
   *         $ref: '#/components/responses/ValidationError'
   *       429:
   *         $ref: '#/components/responses/RateLimited'
   */
  router.get("/", validate(...listGoalsRules), goals.list);
  router.post("/", validate(...createGoalRules), goals.create);

  /**
   * @openapi
   * /v1/goals/{id}:
   *   get:
   *     tags: [Goals]
   *     summary: Get a goal with milestones, habits, tasks and progress
   *     description: >-
   *       Returns the owned goal with its milestones in position order, its habits
   *       (current schedule summary and monthly plan), its tasks in task order, child
   *       counts and derived completion progress. Foreign ids and the hidden default
   *       goal return `404 not_found`.
   *     operationId: getGoal
   *     security:
   *       - sessionCookie: []
   *     parameters:
   *       - $ref: '#/components/parameters/GoalId'
   *     responses:
   *       200:
   *         description: Goal detail.
   *         content:
   *           application/json:
   *             schema:
   *               $ref: '#/components/schemas/GoalResponse'
   *       401:
   *         $ref: '#/components/responses/Unauthenticated'
   *       404:
   *         $ref: '#/components/responses/NotFound'
   *       422:
   *         $ref: '#/components/responses/ValidationError'
   *       429:
   *         $ref: '#/components/responses/RateLimited'
   *   patch:
   *     tags: [Goals]
   *     summary: Update or archive/unarchive a goal
   *     description: >-
   *       Partially updates `title`, `description`, `year` and/or `archived`; at least
   *       one is required. Archiving sets `archivedAt` if unset; unarchiving clears it.
   *       Archived goals are hidden from default lists, and their habits and tasks are
   *       excluded from Today, while all history remains queryable with
   *       `archived=true`. Deleting is irreversible.
   *     operationId: updateGoal
   *     security:
   *       - sessionCookie: []
   *     parameters:
   *       - $ref: '#/components/parameters/GoalId'
   *     requestBody:
   *       required: true
   *       content:
   *         application/json:
   *           schema:
   *             $ref: '#/components/schemas/UpdateGoalRequest'
   *     responses:
   *       200:
   *         description: Updated goal detail.
   *         content:
   *           application/json:
   *             schema:
   *               $ref: '#/components/schemas/GoalResponse'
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
   *     tags: [Goals]
   *     summary: Delete a goal and all of its children
   *     description: >-
   *       Permanently deletes an owned goal. Milestones, tasks, habits, schedules,
   *       check-ins and monthly plans cascade through the database; this is
   *       irreversible. Use the detail counts before confirming in the UI.
   *     operationId: deleteGoal
   *     security:
   *       - sessionCookie: []
   *     parameters:
   *       - $ref: '#/components/parameters/GoalId'
   *     responses:
   *       200:
   *         description: Goal deleted.
   *         content:
   *           application/json:
   *             schema:
   *               $ref: '#/components/schemas/MessageResponse'
   *             example:
   *               message: Goal deleted.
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
  router.get("/:id", validate(...getGoalRules), goals.get);
  router.patch("/:id", validate(...updateGoalRules), goals.update);
  router.delete("/:id", validate(...deleteGoalRules), goals.remove);

  /**
   * @openapi
   * /v1/goals/{goalId}/milestones:
   *   get:
   *     tags: [Milestones]
   *     summary: List a goal's milestones
   *     description: >-
   *       Returns the owned goal's milestones ordered by position ascending, then id.
   *       This is a small bounded list returned as a plain array.
   *     operationId: listGoalMilestones
   *     security:
   *       - sessionCookie: []
   *     parameters:
   *       - $ref: '#/components/parameters/GoalPathId'
   *     responses:
   *       200:
   *         description: Milestones in position order.
   *         content:
   *           application/json:
   *             schema:
   *               $ref: '#/components/schemas/MilestoneListResponse'
   *       401:
   *         $ref: '#/components/responses/Unauthenticated'
   *       404:
   *         $ref: '#/components/responses/NotFound'
   *       422:
   *         $ref: '#/components/responses/ValidationError'
   *       429:
   *         $ref: '#/components/responses/RateLimited'
   *   post:
   *     tags: [Milestones]
   *     summary: Create a milestone in a goal
   *     description: >-
   *       Creates a milestone with a trimmed title (1–200 characters), optional
   *       description (≤ 2,000 characters), optional `dueDate` (Y-M-D calendar date) and
   *       optional non-negative `position`. When `position` is omitted the milestone is
   *       appended after the current maximum position.
   *     operationId: createMilestone
   *     security:
   *       - sessionCookie: []
   *     parameters:
   *       - $ref: '#/components/parameters/GoalPathId'
   *     requestBody:
   *       required: true
   *       content:
   *         application/json:
   *           schema:
   *             $ref: '#/components/schemas/CreateMilestoneRequest'
   *           example:
   *             title: Finish first book
   *             dueDate: "2026-03-31"
   *     responses:
   *       201:
   *         description: Milestone created.
   *         content:
   *           application/json:
   *             schema:
   *               $ref: '#/components/schemas/MilestoneResponse'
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
  router.get("/:goalId/milestones", validate(...listMilestonesRules), milestones.list);
  router.post("/:goalId/milestones", validate(...createMilestoneRules), milestones.create);

  /**
   * @openapi
   * /v1/goals/{goalId}/milestones/order:
   *   put:
   *     tags: [Milestones]
   *     summary: Atomically reorder a goal's milestones
   *     description: >-
   *       Accepts the complete ordered list of milestone ids for the owned goal.
   *       Every milestone of the goal must appear exactly once, with no duplicates or
   *       foreign ids (`422 validation_error` otherwise). Positions are rewritten to
   *       0..n-1 in one database transaction and the reordered list is returned.
   *     operationId: reorderGoalMilestones
   *     security:
   *       - sessionCookie: []
   *     parameters:
   *       - $ref: '#/components/parameters/GoalPathId'
   *     requestBody:
   *       required: true
   *       content:
   *         application/json:
   *           schema:
   *             $ref: '#/components/schemas/ReorderMilestonesRequest'
   *           example:
   *             milestoneIds: [3, 1, 2]
   *     responses:
   *       200:
   *         description: Reordered milestones in position order.
   *         content:
   *           application/json:
   *             schema:
   *               $ref: '#/components/schemas/MilestoneListResponse'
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
  router.put("/:goalId/milestones/order", validate(...reorderMilestonesRules), milestones.reorder);

  /**
   * @openapi
   * /v1/goals/{goalId}/tasks:
   *   get:
   *     tags: [Tasks]
   *     summary: List and filter a goal's tasks
   *     description: >-
   *       Returns a paginated list of the owned goal's tasks ordered open before
   *       completed, then due date ascending with no due date last, then creation
   *       order. Optional filters: `milestoneId` (tasks attached to one milestone),
   *       `status` (`open` or `completed`), and `due` (`overdue` for due before the
   *       user's current diary day, `due_today`, `upcoming` for after today, or `none`
   *       for tasks without a due date). Response shape is `{ items, nextCursor }`.
   *     operationId: listGoalTasks
   *     security:
   *       - sessionCookie: []
   *     parameters:
   *       - $ref: '#/components/parameters/GoalPathId'
   *       - in: query
   *         name: milestoneId
   *         required: false
   *         schema: { type: integer, minimum: 1 }
   *       - in: query
   *         name: status
   *         required: false
   *         schema: { type: string, enum: [open, completed] }
   *       - in: query
   *         name: due
   *         required: false
   *         schema: { type: string, enum: [overdue, due_today, upcoming, none] }
   *       - $ref: '#/components/parameters/Limit'
   *       - $ref: '#/components/parameters/Cursor'
   *     responses:
   *       200:
   *         description: A page of tasks.
   *         content:
   *           application/json:
   *             schema:
   *               $ref: '#/components/schemas/TaskListResponse'
   *       401:
   *         $ref: '#/components/responses/Unauthenticated'
   *       404:
   *         $ref: '#/components/responses/NotFound'
   *       422:
   *         $ref: '#/components/responses/ValidationError'
   *       429:
   *         $ref: '#/components/responses/RateLimited'
   *   post:
   *     tags: [Tasks]
   *     summary: Create a task in a goal
   *     description: >-
   *       Creates a task with a trimmed title (1–200 characters), optional `dueDate`
   *       (Y-M-D) and optional `milestoneId`. The milestone must belong to the same goal
   *       and the same user; cross-goal attempts return `422 validation_error` with a
   *       `milestoneId` field error.
   *     operationId: createTask
   *     security:
   *       - sessionCookie: []
   *     parameters:
   *       - $ref: '#/components/parameters/GoalPathId'
   *     requestBody:
   *       required: true
   *       content:
   *         application/json:
   *           schema:
   *             $ref: '#/components/schemas/CreateTaskRequest'
   *           example:
   *             title: Buy the first book
   *             dueDate: "2026-01-15"
   *             milestoneId: 1
   *     responses:
   *       201:
   *         description: Task created.
   *         content:
   *           application/json:
   *             schema:
   *               $ref: '#/components/schemas/TaskResponse'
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
  router.get("/:goalId/tasks", validate(...listTasksRules), tasks.list);
  router.post("/:goalId/tasks", validate(...createTaskRules), tasks.create);

  return router;
}

import { Router } from "express";
import { TaskController } from "../../controllers/task.controller.js";
import { authenticate } from "../../middlewares/authenticate.js";
import {
  validate,
  getTaskRules,
  updateTaskRules,
  deleteTaskRules,
} from "../../middlewares/validate.js";

export function createTasksRouter(taskService) {
  const router = Router();
  const ctrl = new TaskController(taskService);

  router.use(authenticate);

  /**
   * @openapi
   * /v1/tasks/{id}:
   *   get:
   *     tags: [Tasks]
   *     summary: Get a task
   *     description: Returns one task belonging to a goal owned by the signed-in user.
   *     operationId: getTask
   *     security:
   *       - sessionCookie: []
   *     parameters:
   *       - $ref: '#/components/parameters/TaskId'
   *     responses:
   *       200:
   *         description: The task.
   *         content:
   *           application/json:
   *             schema:
   *               $ref: '#/components/schemas/TaskResponse'
   *       401:
   *         $ref: '#/components/responses/Unauthenticated'
   *       404:
   *         $ref: '#/components/responses/NotFound'
   *       422:
   *         $ref: '#/components/responses/ValidationError'
   *       429:
   *         $ref: '#/components/responses/RateLimited'
   *   patch:
   *     tags: [Tasks]
   *     summary: Update, complete, uncomplete or re-link a task
   *     description: >-
   *       Partially updates `title`, `dueDate`, `milestoneId` and/or `completed`; at
   *       least one is required. `dueDate: null` clears the due date; `milestoneId: null`
   *       unlinks the milestone, while a non-null milestone must belong to the task's
   *       current goal (cross-goal attempts return `422 validation_error`). Re-parenting
   *       to another goal in one update is not allowed; unknown fields are ignored.
   *       Setting `completed: true` preserves an existing completion timestamp;
   *       `false` clears it.
   *     operationId: updateTask
   *     security:
   *       - sessionCookie: []
   *     parameters:
   *       - $ref: '#/components/parameters/TaskId'
   *     requestBody:
   *       required: true
   *       content:
   *         application/json:
   *           schema:
   *             $ref: '#/components/schemas/UpdateTaskRequest'
   *     responses:
   *       200:
   *         description: Updated task.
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
   *   delete:
   *     tags: [Tasks]
   *     summary: Delete a task
   *     description: Permanently deletes an owned task. This is irreversible.
   *     operationId: deleteTask
   *     security:
   *       - sessionCookie: []
   *     parameters:
   *       - $ref: '#/components/parameters/TaskId'
   *     responses:
   *       200:
   *         description: Task deleted.
   *         content:
   *           application/json:
   *             schema:
   *               $ref: '#/components/schemas/MessageResponse'
   *             example:
   *               message: Task deleted.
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
  router.get("/:id", validate(...getTaskRules), ctrl.get);
  router.patch("/:id", validate(...updateTaskRules), ctrl.update);
  router.delete("/:id", validate(...deleteTaskRules), ctrl.remove);

  return router;
}

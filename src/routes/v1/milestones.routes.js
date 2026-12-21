import { Router } from "express";
import { MilestoneController } from "../../controllers/milestone.controller.js";
import { authenticate } from "../../middlewares/authenticate.js";
import {
  validate,
  getMilestoneRules,
  updateMilestoneRules,
  deleteMilestoneRules,
} from "../../middlewares/validate.js";

export function createMilestonesRouter(milestoneService) {
  const router = Router();
  const ctrl = new MilestoneController(milestoneService);

  router.use(authenticate);

  /**
   * @openapi
   * /v1/milestones/{id}:
   *   get:
   *     tags: [Milestones]
   *     summary: Get a milestone
   *     description: Returns one milestone belonging to a goal owned by the signed-in user.
   *     operationId: getMilestone
   *     security:
   *       - sessionCookie: []
   *     parameters:
   *       - $ref: '#/components/parameters/MilestoneId'
   *     responses:
   *       200:
   *         description: The milestone.
   *         content:
   *           application/json:
   *             schema:
   *               $ref: '#/components/schemas/MilestoneResponse'
   *       401:
   *         $ref: '#/components/responses/Unauthenticated'
   *       404:
   *         $ref: '#/components/responses/NotFound'
   *       422:
   *         $ref: '#/components/responses/ValidationError'
   *       429:
   *         $ref: '#/components/responses/RateLimited'
   *   patch:
   *     tags: [Milestones]
   *     summary: Update, complete or uncomplete a milestone
   *     description: >-
   *       Partially updates `title`, `description`, `dueDate`, `position` and/or
   *       `completed`; at least one is required. Setting `completed: true` fills
   *       `completedAt` if empty and preserves an existing timestamp; `false` clears it.
   *       Setting `dueDate` or `description` to null (or blank description) clears it.
   *     operationId: updateMilestone
   *     security:
   *       - sessionCookie: []
   *     parameters:
   *       - $ref: '#/components/parameters/MilestoneId'
   *     requestBody:
   *       required: true
   *       content:
   *         application/json:
   *           schema:
   *             $ref: '#/components/schemas/UpdateMilestoneRequest'
   *     responses:
   *       200:
   *         description: Updated milestone.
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
   *   delete:
   *     tags: [Milestones]
   *     summary: Delete a milestone and unlink its children
   *     description: >-
   *       Deletes an owned milestone. Habits and tasks attached to it remain in the same
   *       goal with `milestoneId` cleared to null (database trigger), never orphaned or
   *       deleted.
   *     operationId: deleteMilestone
   *     security:
   *       - sessionCookie: []
   *     parameters:
   *       - $ref: '#/components/parameters/MilestoneId'
   *     responses:
   *       200:
   *         description: Milestone deleted; children unlinked.
   *         content:
   *           application/json:
   *             schema:
   *               $ref: '#/components/schemas/MessageResponse'
   *             example:
   *               message: Milestone deleted.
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
  router.get("/:id", validate(...getMilestoneRules), ctrl.get);
  router.patch("/:id", validate(...updateMilestoneRules), ctrl.update);
  router.delete("/:id", validate(...deleteMilestoneRules), ctrl.remove);

  return router;
}

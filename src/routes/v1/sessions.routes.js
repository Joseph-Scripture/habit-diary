import { Router } from "express";
import { SessionController } from "../../controllers/session.controller.js";
import { authenticate } from "../../middlewares/authenticate.js";
import { validate, deleteSessionRules } from "../../middlewares/validate.js";

export function createSessionsRouter(authService) {
  const router = Router();
  const ctrl = new SessionController(authService);

  router.use(authenticate);

  /**
   * @openapi
   * /v1/me/sessions:
   *   get:
   *     tags: [Profile]
   *     summary: List active sessions and devices
   *     description: >-
   *       Lists non-expired sessions for the signed-in account ordered by most
   *       recent activity. Includes a safe session id (never the token hash),
   *       user agent, creation/last-used/expiry timestamps and whether the
   *       current request belongs to that session.
   *     operationId: listSessions
   *     security:
   *       - sessionCookie: []
   *     responses:
   *       200:
   *         description: Active sessions.
   *       401:
   *         $ref: '#/components/responses/Unauthenticated'
   *       429:
   *         $ref: '#/components/responses/RateLimited'
   */
  router.get("/", ctrl.list);

  /**
   * @openapi
   * /v1/me/sessions/{id}:
   *   delete:
   *     tags: [Profile]
   *     summary: Revoke a session/device
   *     description: >-
   *       Deletes one session owned by the signed-in account, also removing push
   *       subscriptions tied to it. Revoking the current session clears the
   *       session cookie.
   *     operationId: revokeSession
   *     security:
   *       - sessionCookie: []
   *     parameters:
   *       - in: path
   *         name: id
   *         required: true
   *         schema: { type: string, format: uuid }
   *     responses:
   *       200:
   *         description: Session revoked.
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
  router.delete("/:id", validate(...deleteSessionRules), ctrl.revoke);

  return router;
}

import { Router } from "express";
import { NotificationController } from "../../controllers/notification.controller.js";
import { authenticate } from "../../middlewares/authenticate.js";
import { validate, pushSubscriptionIdRules } from "../../middlewares/validate.js";

export function createNotificationsRouter(notificationService, limiters) {
  const router = Router();
  const ctrl = new NotificationController(notificationService);

  router.use(authenticate);

  /**
   * @openapi
   * /v1/notifications:
   *   get:
   *     tags: [Notifications]
   *     summary: Get push notification configuration, preferences and subscriptions
   *     description: >-
   *       Returns whether Web Push is configured on the server (and the VAPID public key
   *       when enabled), the signed-in user's reminder preferences and the browser
   *       subscriptions registered to this account. Subscription secrets are never returned.
   *     operationId: getNotificationState
   *     security:
   *       - sessionCookie: []
   *     responses:
   *       200:
   *         description: Push state and reminder preferences.
   *       401:
   *         $ref: '#/components/responses/Unauthenticated'
   *       429:
   *         $ref: '#/components/responses/RateLimited'
   */
  router.get("/", ctrl.getState);

  /**
   * @openapi
   * /v1/notifications/preferences:
   *   patch:
   *     tags: [Notifications]
   *     summary: Update reminder preferences
   *     description: >-
   *       Partially updates daily habit reminder and/or weekly review settings. Times are
   *       local wall-clock `HH:MM` values interpreted in the user's profile timezone;
   *       `weeklyReviewDay` is an ISO weekday (1 = Monday, 7 = Sunday). Preferences can
   *       be saved even when push is disabled on the server.
   *     operationId: updateNotificationPreferences
   *     security:
   *       - sessionCookie: []
   *     responses:
   *       200:
   *         description: Saved preferences.
   *       401:
   *         $ref: '#/components/responses/Unauthenticated'
   *       403:
   *         $ref: '#/components/responses/CsrfRejected'
   *       422:
   *         $ref: '#/components/responses/ValidationError'
   *       429:
   *         $ref: '#/components/responses/RateLimited'
   */
  router.patch("/preferences", limiters.notifications, ctrl.updatePreferences);

  /**
   * @openapi
   * /v1/notifications/subscriptions:
   *   post:
   *     tags: [Notifications]
   *     summary: Register a browser push subscription
   *     description: >-
   *       Stores a Web Push subscription for the current session. The same browser
   *       endpoint is reassigned if the browser signs into another account. Signing out
   *       or revoking the session removes its subscriptions automatically. Returns `503`
   *       when push is disabled on the server.
   *     operationId: subscribeToPush
   *     security:
   *       - sessionCookie: []
   *     requestBody:
   *       required: true
   *       content:
   *         application/json:
   *           schema:
   *             type: object
   *             required: [endpoint, keys]
   *             properties:
   *               endpoint: { type: string, format: uri }
   *               keys:
   *                 type: object
   *                 required: [p256dh, auth]
   *                 properties:
   *                   p256dh: { type: string }
   *                   auth: { type: string }
   *     responses:
   *       201:
   *         description: Subscription registered.
   *       401:
   *         $ref: '#/components/responses/Unauthenticated'
   *       403:
   *         $ref: '#/components/responses/CsrfRejected'
   *       422:
   *         $ref: '#/components/responses/ValidationError'
   *       503:
   *         description: Push notifications are disabled on this server.
   *       429:
   *         $ref: '#/components/responses/RateLimited'
   */
  router.post("/subscriptions", limiters.pushSubscriptions, ctrl.subscribe);

  /**
   * @openapi
   * /v1/notifications/subscriptions/{id}:
   *   delete:
   *     tags: [Notifications]
   *     summary: Remove a browser push subscription
   *     description: Deletes one push subscription owned by the signed-in user.
   *     operationId: unsubscribeFromPush
   *     security:
   *       - sessionCookie: []
   *     responses:
   *       200:
   *         $ref: '#/components/responses/OkMessage'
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
  router.delete("/subscriptions/:id", limiters.notifications, validate(...pushSubscriptionIdRules), ctrl.unsubscribe);

  return router;
}

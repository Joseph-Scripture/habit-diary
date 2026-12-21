import { Router } from "express";
import { ProfileController } from "../../controllers/profile.controller.js";
import { authenticate } from "../../middlewares/authenticate.js";
import { validate, updateProfileRules } from "../../middlewares/validate.js";

export function createMeRouter(profileService) {
  const router = Router();
  const ctrl = new ProfileController(profileService);

  router.use(authenticate);

  /**
   * @openapi
   * /v1/me:
   *   get:
   *     tags: [Profile]
   *     summary: Get the signed-in user's profile and preferences
   *     description: >-
   *       Returns the public profile fields of the signed-in user: name, email (read-only),
   *       IANA timezone and locale (`en` or `fr`).
   *     operationId: getProfile
   *     security:
   *       - sessionCookie: []
   *     responses:
   *       200:
   *         description: The signed-in user's profile.
   *         content:
   *           application/json:
   *             schema:
   *               $ref: '#/components/schemas/MeResponse'
   *       401:
   *         $ref: '#/components/responses/Unauthenticated'
   *       429:
   *         $ref: '#/components/responses/RateLimited'
   *   patch:
   *     tags: [Profile]
   *     summary: Update profile and preferences
   *     description: >-
   *       Partially updates `name`, `timezone` and/or `locale`; at least one must be provided.
   *       Email is read-only and unknown fields are ignored. `name` is trimmed (max 100 chars) and
   *       an empty string or `null` clears it. `timezone` must be an IANA name accepted by
   *       PostgreSQL `pg_timezone_names`; changing it affects future diary-day calculations only
   *       and never rewrites stored dates. `locale` is `en` or `fr` (case-insensitive).
   *     operationId: updateProfile
   *     security:
   *       - sessionCookie: []
   *     requestBody:
   *       required: true
   *       content:
   *         application/json:
   *           schema:
   *             $ref: '#/components/schemas/UpdateProfileRequest'
   *     responses:
   *       200:
   *         description: Profile updated.
   *         content:
   *           application/json:
   *             schema:
   *               $ref: '#/components/schemas/MeResponse'
   *             example:
   *               user:
   *                 id: 4c7b6a7e-9a1d-4f2e-8b3c-1f2e3d4c5b6a
   *                 email: alice@example.com
   *                 name: Alice
   *                 timezone: Europe/Paris
   *                 locale: fr
   *                 createdAt: "2026-12-21T12:00:00.000Z"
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
  router.get("/", ctrl.getMe);
  router.patch("/", validate(...updateProfileRules), ctrl.updateMe);

  return router;
}

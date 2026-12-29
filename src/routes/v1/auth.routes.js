import { Router } from "express";
import { AuthController } from "../../controllers/auth.controller.js";
import { authenticate } from "../../middlewares/authenticate.js";
import {
  validate,
  registerRules,
  loginRules,
  forgotPasswordRules,
  resetPasswordRules,
  deleteAccountRules,
} from "../../middlewares/validate.js";

export function createAuthRouter(authService, limiters) {
  const router = Router();
  const ctrl = new AuthController(authService);

  // Aggregate per-IP limit across all auth endpoints, then per-route limits.
  router.use(limiters.auth);

  // Public

  /**
   * @openapi
   * /v1/auth/register:
   *   post:
   *     tags: [Auth]
   *     summary: Register a new account
   *     description: >-
   *       Creates an active account immediately; no email verification is needed. The password
   *       must be 8-72 characters and contain a lowercase letter, an uppercase letter, a number and
   *       a special character. Emails are trimmed and case-insensitive; an already registered
   *       email is rejected with `409 email_taken`.
   *     operationId: register
   *     requestBody:
   *       required: true
   *       content:
   *         application/json:
   *           schema:
   *             $ref: '#/components/schemas/RegisterRequest'
   *     responses:
   *       201:
   *         description: Account created and ready to sign in.
   *         content:
   *           application/json:
   *             schema:
   *               $ref: '#/components/schemas/RegisterResponse'
   *             example:
   *               message: Account created successfully. You can now sign in.
   *               user:
   *                 id: 4c7b6a7e-9a1d-4f2e-8b3c-1f2e3d4c5b6a
   *                 email: alice@example.com
   *                 name: Alice
   *                 timezone: Africa/Douala
   *                 locale: en
   *                 createdAt: "2026-12-21T12:00:00.000Z"
   *       403:
   *         $ref: '#/components/responses/CsrfRejected'
   *       409:
   *         $ref: '#/components/responses/EmailTaken'
   *       415:
   *         $ref: '#/components/responses/UnsupportedMediaType'
   *       422:
   *         $ref: '#/components/responses/ValidationError'
   *       429:
   *         $ref: '#/components/responses/RateLimited'
   */
  router.post(
    "/register",
    limiters.emailGlobalMinute,
    limiters.emailGlobalDay,
    limiters.emailGlobalMonth,
    limiters.emailIp,
    limiters.register,
    validate(...registerRules),
    ctrl.register,
  );
  router.post(
    "/login",
    limiters.emailGlobalMinute,
    limiters.emailGlobalDay,
    limiters.emailGlobalMonth,
    limiters.emailIp,
    limiters.emailLoginRecipient,
    limiters.login,
    validate(...loginRules),
    ctrl.login,
  );

  /**
   * @openapi
   * /v1/auth/forgot-password:
   *   post:
   *     tags: [Auth]
   *     summary: Request a password reset link
   *     description: >-
   *       Emails a single-use password reset link when the account exists. Always responds with
   *       the same generic message so email addresses cannot be enumerated.
   *     operationId: forgotPassword
   *     requestBody:
   *       required: true
   *       content:
   *         application/json:
   *           schema:
   *             $ref: '#/components/schemas/EmailRequest'
   *     responses:
   *       200:
   *         description: Request accepted. A reset link is sent only if the account exists.
   *         content:
   *           application/json:
   *             schema:
   *               $ref: '#/components/schemas/MessageResponse'
   *             example:
   *               message: If that email is registered, a password reset link has been sent.
   *       403:
   *         $ref: '#/components/responses/CsrfRejected'
   *       415:
   *         $ref: '#/components/responses/UnsupportedMediaType'
   *       422:
   *         $ref: '#/components/responses/ValidationError'
   *       429:
   *         $ref: '#/components/responses/RateLimited'
   */
  router.post(
    "/forgot-password",
    limiters.emailGlobalMinute,
    limiters.emailGlobalDay,
    limiters.emailGlobalMonth,
    limiters.emailIp,
    limiters.emailForgotRecipient,
    limiters.forgotPassword,
    validate(...forgotPasswordRules),
    ctrl.forgotPassword,
  );

  /**
   * @openapi
   * /v1/auth/reset-password:
   *   post:
   *     tags: [Auth]
   *     summary: Reset the password with a reset token
   *     description: >-
   *       Consumes the single-use token atomically, sets the new password and revokes every
   *       session belonging to the account.
   *     operationId: resetPassword
   *     requestBody:
   *       required: true
   *       content:
   *         application/json:
   *           schema:
   *             $ref: '#/components/schemas/ResetPasswordRequest'
   *     responses:
   *       200:
   *         description: Password updated and existing sessions revoked.
   *         content:
   *           application/json:
   *             schema:
   *               $ref: '#/components/schemas/MessageResponse'
   *             example:
   *               message: Password reset successfully. Please sign in with your new password.
   *       400:
   *         description: The token is invalid, already used or expired (`invalid_token`).
   *         content:
   *           application/json:
   *             schema:
   *               $ref: '#/components/schemas/Error'
   *             example:
   *               error:
   *                 code: invalid_token
   *                 message: This password reset link is invalid, already used, or has expired.
   *       403:
   *         $ref: '#/components/responses/CsrfRejected'
   *       415:
   *         $ref: '#/components/responses/UnsupportedMediaType'
   *       422:
   *         $ref: '#/components/responses/ValidationError'
   *       429:
   *         $ref: '#/components/responses/RateLimited'
   */
  router.post("/reset-password", limiters.resetPassword, validate(...resetPasswordRules), ctrl.resetPassword);

  // Authenticated

  /**
   * @openapi
   * /v1/auth/logout:
   *   post:
   *     tags: [Auth]
   *     summary: Sign out of the current session
   *     description: Deletes the current session and clears the session cookie. Other sessions remain valid.
   *     operationId: logout
   *     security:
   *       - sessionCookie: []
   *     responses:
   *       200:
   *         description: Signed out. The session cookie is cleared.
   *         headers:
   *           Set-Cookie:
   *             description: Expired session cookie.
   *             schema:
   *               type: string
   *         content:
   *           application/json:
   *             schema:
   *               $ref: '#/components/schemas/MessageResponse'
   *             example:
   *               message: Signed out successfully.
   *       401:
   *         $ref: '#/components/responses/Unauthenticated'
   *       403:
   *         $ref: '#/components/responses/CsrfRejected'
   *       429:
   *         $ref: '#/components/responses/RateLimited'
   */
  router.post("/logout", authenticate, ctrl.logout);

  /**
   * @openapi
   * /v1/auth/logout-all:
   *   post:
   *     tags: [Auth]
   *     summary: Sign out of all sessions
   *     description: Deletes every session belonging to the signed-in user and clears the current session cookie.
   *     operationId: logoutAll
   *     security:
   *       - sessionCookie: []
   *     responses:
   *       200:
   *         description: All sessions revoked. The session cookie is cleared.
   *         content:
   *           application/json:
   *             schema:
   *               $ref: '#/components/schemas/MessageResponse'
   *             example:
   *               message: Signed out of all sessions.
   *       401:
   *         $ref: '#/components/responses/Unauthenticated'
   *       403:
   *         $ref: '#/components/responses/CsrfRejected'
   *       429:
   *         $ref: '#/components/responses/RateLimited'
   */
  router.post("/logout-all", authenticate, ctrl.logoutAll);

  /**
   * @openapi
   * /v1/auth/me:
   *   get:
   *     tags: [Auth]
   *     summary: Get the signed-in user's profile
   *     description: Returns the public profile fields of the user who owns the session cookie.
   *     operationId: getMe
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
   */
  router.get("/me", authenticate, ctrl.me);

  /**
   * @openapi
   * /v1/auth/account:
   *   delete:
   *     tags: [Auth]
   *     summary: Delete the signed-in user's account
   *     description: >-
   *       Permanently deletes the account after confirming the current password. Database cascades
   *       remove goals, milestones, habits, schedules, check-ins, tasks, journal entries, AI request
   *       rows, sessions and tokens. This cannot be undone.
   *     operationId: deleteAccount
   *     security:
   *       - sessionCookie: []
   *     requestBody:
   *       required: true
   *       content:
   *         application/json:
   *           schema:
   *             $ref: '#/components/schemas/DeleteAccountRequest'
   *     responses:
   *       200:
   *         description: Account deleted and session cookie cleared.
   *         content:
   *           application/json:
   *             schema:
   *               $ref: '#/components/schemas/MessageResponse'
   *             example:
   *               message: Account deleted.
   *       401:
   *         description: Missing or invalid session (`unauthenticated`), or the confirmation password is wrong (`invalid_credentials`).
   *         content:
   *           application/json:
   *             schema:
   *               $ref: '#/components/schemas/Error'
   *             examples:
   *               unauthenticated:
   *                 value:
   *                   error:
   *                     code: unauthenticated
   *                     message: Authentication required.
   *               invalid_credentials:
   *                 value:
   *                   error:
   *                     code: invalid_credentials
   *                     message: Password is incorrect.
   *       403:
   *         $ref: '#/components/responses/CsrfRejected'
   *       415:
   *         $ref: '#/components/responses/UnsupportedMediaType'
   *       422:
   *         $ref: '#/components/responses/ValidationError'
   *       429:
   *         $ref: '#/components/responses/RateLimited'
   */
  router.delete("/account", authenticate, limiters.accountDelete, validate(...deleteAccountRules), ctrl.deleteAccount);

  return router;
}

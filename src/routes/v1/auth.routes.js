import { Router } from "express";
import { AuthController } from "../../controllers/auth.controller.js";
import { authenticate } from "../../middlewares/authenticate.js";
import {
  validate,
  registerRules,
  loginRules,
  forgotPasswordRules,
  resendVerificationRules,
  resetPasswordRules,
  verifyEmailRules,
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
   *       Creates an account and emails a verification link. The response is identical whether or
   *       not the email is already registered; if it is, the existing owner receives a
   *       "someone tried to sign up" notice instead of a verification link.
   *     operationId: register
   *     requestBody:
   *       required: true
   *       content:
   *         application/json:
   *           schema:
   *             $ref: '#/components/schemas/RegisterRequest'
   *     responses:
   *       201:
   *         description: Registration accepted. Check email for the next step.
   *         content:
   *           application/json:
   *             schema:
   *               $ref: '#/components/schemas/MessageResponse'
   *             example:
   *               message: Account created. Please check your email to verify your address.
   *       403:
   *         $ref: '#/components/responses/CsrfRejected'
   *       415:
   *         $ref: '#/components/responses/UnsupportedMediaType'
   *       422:
   *         $ref: '#/components/responses/ValidationError'
   *       429:
   *         $ref: '#/components/responses/RateLimited'
   */
  router.post("/register", limiters.register, validate(...registerRules), ctrl.register);

  /**
   * @openapi
   * /v1/auth/verify-email:
   *   get:
   *     tags: [Auth]
   *     summary: Verify an email address
   *     description: >-
   *       Consumes the single-use token from the verification email link and marks the account
   *       email as verified.
   *     operationId: verifyEmail
   *     parameters:
   *       - in: query
   *         name: token
   *         required: true
   *         description: Raw verification token from the email link.
   *         schema:
   *           type: string
   *           minLength: 1
   *           maxLength: 256
   *     responses:
   *       200:
   *         description: Email verified successfully.
   *         content:
   *           application/json:
   *             schema:
   *               $ref: '#/components/schemas/MessageResponse'
   *             example:
   *               message: Email verified successfully.
   *       400:
   *         description: The token is invalid, already used or expired (`invalid_token`).
   *         content:
   *           application/json:
   *             schema:
   *               $ref: '#/components/schemas/Error'
   *             example:
   *               error:
   *                 code: invalid_token
   *                 message: This verification link is invalid or has expired.
   *       422:
   *         $ref: '#/components/responses/ValidationError'
   *       429:
   *         $ref: '#/components/responses/RateLimited'
   */
  router.get("/verify-email", validate(...verifyEmailRules), ctrl.verifyEmail);

  /**
   * @openapi
   * /v1/auth/resend-verification:
   *   post:
   *     tags: [Auth]
   *     summary: Resend the verification email
   *     description: >-
   *       Sends a fresh verification link when the email belongs to an existing unverified account.
   *       Always responds with the same generic message.
   *     operationId: resendVerification
   *     requestBody:
   *       required: true
   *       content:
   *         application/json:
   *           schema:
   *             $ref: '#/components/schemas/EmailRequest'
   *     responses:
   *       200:
   *         description: Request accepted. A new link is sent only for registered, unverified emails.
   *         content:
   *           application/json:
   *             schema:
   *               $ref: '#/components/schemas/MessageResponse'
   *             example:
   *               message: If that email is registered and unverified, a new link has been sent.
   *       403:
   *         $ref: '#/components/responses/CsrfRejected'
   *       415:
   *         $ref: '#/components/responses/UnsupportedMediaType'
   *       422:
   *         $ref: '#/components/responses/ValidationError'
   *       429:
   *         $ref: '#/components/responses/RateLimited'
   */
  router.post("/resend-verification", limiters.resendVerification, validate(...resendVerificationRules), ctrl.resendVerification);

  /**
   * @openapi
   * /v1/auth/login:
   *   post:
   *     tags: [Auth]
   *     summary: Sign in and start a session
   *     description: >-
   *       Verifies the credentials and sets an HttpOnly session cookie (`session_token`, or
   *       `__Host-session_token` in production). A new session token is issued on every sign-in.
   *     operationId: login
   *     requestBody:
   *       required: true
   *       content:
   *         application/json:
   *           schema:
   *             $ref: '#/components/schemas/LoginRequest'
   *     responses:
   *       200:
   *         description: Signed in. The session cookie is set on the response.
   *         headers:
   *           Set-Cookie:
   *             description: HttpOnly, SameSite=Lax session cookie (also Secure in production).
   *             schema:
   *               type: string
   *               example: session_token=abc123; Path=/; HttpOnly; SameSite=Lax
   *         content:
   *           application/json:
   *             schema:
   *               $ref: '#/components/schemas/MessageResponse'
   *             example:
   *               message: Signed in successfully.
   *       401:
   *         description: Invalid email or password (`invalid_credentials`).
   *         content:
   *           application/json:
   *             schema:
   *               $ref: '#/components/schemas/Error'
   *             example:
   *               error:
   *                 code: invalid_credentials
   *                 message: Invalid email or password.
   *       403:
   *         description: Email not verified (`email_not_verified`) or cross-origin request blocked (`csrf_failed`).
   *         content:
   *           application/json:
   *             schema:
   *               $ref: '#/components/schemas/Error'
   *             examples:
   *               email_not_verified:
   *                 value:
   *                   error:
   *                     code: email_not_verified
   *                     message: Please verify your email address before signing in.
   *               csrf_failed:
   *                 value:
   *                   error:
   *                     code: csrf_failed
   *                     message: Request origin is not allowed.
   *       415:
   *         $ref: '#/components/responses/UnsupportedMediaType'
   *       422:
   *         $ref: '#/components/responses/ValidationError'
   *       429:
   *         $ref: '#/components/responses/RateLimited'
   */
  router.post("/login", limiters.login, validate(...loginRules), ctrl.login);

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
  router.post("/forgot-password", limiters.forgotPassword, validate(...forgotPasswordRules), ctrl.forgotPassword);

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
  router.delete("/account", authenticate, validate(...deleteAccountRules), ctrl.deleteAccount);

  return router;
}

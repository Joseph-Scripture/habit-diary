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
  router.post("/register",            limiters.register,           validate(...registerRules),         ctrl.register);
  router.get( "/verify-email",                                     validate(...verifyEmailRules),      ctrl.verifyEmail);
  router.post("/resend-verification", limiters.resendVerification, validate(...resendVerificationRules), ctrl.resendVerification);
  router.post("/login",               limiters.login,              validate(...loginRules),            ctrl.login);
  router.post("/forgot-password",     limiters.forgotPassword,     validate(...forgotPasswordRules),   ctrl.forgotPassword);
  router.post("/reset-password",      limiters.resetPassword,      validate(...resetPasswordRules),    ctrl.resetPassword);

  // Authenticated
  router.post(  "/logout",     authenticate,                      ctrl.logout);
  router.post(  "/logout-all", authenticate,                      ctrl.logoutAll);
  router.get(   "/me",         authenticate,                      ctrl.me);
  router.delete("/account",    authenticate, validate(...deleteAccountRules), ctrl.deleteAccount);

  return router;
}

import { Router } from "express";
import { AdminController } from "../../controllers/admin.controller.js";
import { authenticate } from "../../middlewares/authenticate.js";
import { requireAdmin } from "../../middlewares/require-admin.js";

export function createAdminRouter(adminService) {
  const router = Router();
  const ctrl = new AdminController(adminService);

  router.use(authenticate, requireAdmin);

  /**
   * @openapi
   * /v1/admin/overview:
   *   get:
   *     tags: [Admin]
   *     summary: Admin dashboard overview
   *     description: >-
   *       Requires an authenticated account with the admin role. Returns the total
   *       number of registered accounts, API requests in the rolling last 60 seconds,
   *       a 60-minute request series, and up to the 100 newest accounts (name, email,
   *       role, joined date). Only request counts per 10-second bucket are stored; no
   *       IP or network data is collected. Admin API traffic, health checks and docs
   *       are excluded from the metrics.
   *     operationId: getAdminOverview
   *     security:
   *       - sessionCookie: []
   *     responses:
   *       200:
   *         description: Current admin overview.
   *       401:
   *         $ref: '#/components/responses/Unauthenticated'
   *       403:
   *         description: The signed-in account is not an administrator.
   *       429:
   *         $ref: '#/components/responses/RateLimited'
   */
  router.get("/overview", ctrl.getOverview);

  return router;
}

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
   *       the masked networks (IPv4 /24, IPv6 /64) active in that window, and a
   *       60-minute request series. Admin API traffic, health checks and docs are
   *       excluded from the metrics.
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

import { AppError } from "../lib/app-error.js";

export class AdminController {
  constructor(adminService) {
    this.adminService = adminService;
    this.getOverview = this.getOverview.bind(this);
  }

  async getOverview(req, res, next) {
    try {
      const overview = await this.adminService.getOverview({
        sessionTokenHash: req.sessionTokenHash,
      });
      res.json(overview);
    } catch (err) {
      // The database function re-checks the session/role on every call, so a
      // demotion or revocation racing the middleware still fails closed as 403.
      if (err?.code === "42501" || /admin access required/i.test(err?.message || "")) {
        return next(new AppError({
          statusCode: 403,
          code: "forbidden",
          message: "Administrator access required.",
        }));
      }
      return next(err);
    }
  }
}

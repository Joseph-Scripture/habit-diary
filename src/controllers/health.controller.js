import { AppError } from "../lib/app-error.js";

export class HealthController {
  constructor(healthService) {
    this.healthService = healthService;
    this.check = this.check.bind(this);
  }

  async check(req, res, next) {
    try {
      const result = await this.healthService.check();
      res.json(result);
    } catch (err) {
      next(new AppError({
        statusCode: 503,
        code: "service_unavailable",
        message: "Database temporarily unavailable.",
        headers: { "Retry-After": "5" },
        cause: err,
      }));
    }
  }
}

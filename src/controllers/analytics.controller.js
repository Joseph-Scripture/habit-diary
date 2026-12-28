export class AnalyticsController {
  constructor(analyticsService) {
    this.analyticsService = analyticsService;
    this.getInsights = this.getInsights.bind(this);
  }

  async getInsights(req, res, next) {
    try {
      const insights = await this.analyticsService.getInsights(req.user.id, req.query.range || "30d");
      res.json(insights);
    } catch (err) {
      next(err);
    }
  }
}

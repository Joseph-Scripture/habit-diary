export class TodayController {
  constructor(todayService) {
    this.todayService = todayService;
    this.getToday = this.getToday.bind(this);
  }

  async getToday(req, res, next) {
    try {
      res.json(await this.todayService.getToday(req.user.id));
    } catch (err) {
      next(err);
    }
  }
}

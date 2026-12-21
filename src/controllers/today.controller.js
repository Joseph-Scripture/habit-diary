export class TodayController {
  constructor(habitService) {
    this.habitService = habitService;
    this.getToday = this.getToday.bind(this);
  }

  async getToday(req, res, next) {
    try {
      res.json(await this.habitService.getToday(req.user.id));
    } catch (err) {
      next(err);
    }
  }
}

export class HabitController {
  constructor(habitService) {
    this.habitService = habitService;
    this.list = this.list.bind(this);
    this.create = this.create.bind(this);
    this.get = this.get.bind(this);
    this.update = this.update.bind(this);
    this.remove = this.remove.bind(this);
    this.updateMonth = this.updateMonth.bind(this);
  }

  async list(req, res, next) {
    try {
      const habits = await this.habitService.listHabits(req.user.id, {
        includeArchived: req.query.includeArchived === "true",
      });
      res.json({ habits });
    } catch (err) {
      next(err);
    }
  }

  async create(req, res, next) {
    try {
      const habit = await this.habitService.createHabit(req.user.id, req.body || {});
      res.status(201).json({ habit });
    } catch (err) {
      next(err);
    }
  }

  async get(req, res, next) {
    try {
      const habit = await this.habitService.getHabit(req.user.id, req.params.id);
      res.json({ habit });
    } catch (err) {
      next(err);
    }
  }

  async update(req, res, next) {
    try {
      const habit = await this.habitService.updateHabit(req.user.id, req.params.id, req.body || {});
      res.json({ habit });
    } catch (err) {
      next(err);
    }
  }

  async remove(req, res, next) {
    try {
      const result = await this.habitService.deleteHabit(req.user.id, req.params.id);
      res.json(result);
    } catch (err) {
      next(err);
    }
  }

  async updateMonth(req, res, next) {
    try {
      const month = await this.habitService.updateMonth(
        req.user.id,
        req.params.habitId,
        req.params.monthId,
        req.body || {},
      );
      res.json({ month });
    } catch (err) {
      next(err);
    }
  }
}

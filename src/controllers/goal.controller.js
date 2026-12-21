export class GoalController {
  constructor(goalService) {
    this.goalService = goalService;
    this.list = this.list.bind(this);
    this.create = this.create.bind(this);
    this.get = this.get.bind(this);
    this.update = this.update.bind(this);
    this.remove = this.remove.bind(this);
  }

  async list(req, res, next) {
    try {
      const result = await this.goalService.listGoals(req.user.id, {
        year: req.query.year,
        archived: req.query.archived,
        limit: req.query.limit,
        cursor: req.query.cursor,
      });
      res.json(result);
    } catch (err) {
      next(err);
    }
  }

  async create(req, res, next) {
    try {
      const goal = await this.goalService.createGoal(req.user.id, req.body || {});
      res.status(201).json({ goal });
    } catch (err) {
      next(err);
    }
  }

  async get(req, res, next) {
    try {
      const goal = await this.goalService.getGoal(req.user.id, req.params.id);
      res.json({ goal });
    } catch (err) {
      next(err);
    }
  }

  async update(req, res, next) {
    try {
      const goal = await this.goalService.updateGoal(req.user.id, req.params.id, req.body || {});
      res.json({ goal });
    } catch (err) {
      next(err);
    }
  }

  async remove(req, res, next) {
    try {
      const result = await this.goalService.deleteGoal(req.user.id, req.params.id);
      res.json(result);
    } catch (err) {
      next(err);
    }
  }
}

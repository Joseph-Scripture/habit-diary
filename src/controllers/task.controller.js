export class TaskController {
  constructor(taskService) {
    this.taskService = taskService;
    this.list = this.list.bind(this);
    this.create = this.create.bind(this);
    this.get = this.get.bind(this);
    this.update = this.update.bind(this);
    this.remove = this.remove.bind(this);
  }

  async list(req, res, next) {
    try {
      const result = await this.taskService.listTasks(req.user.id, req.params.goalId, {
        milestoneId: req.query.milestoneId,
        status: req.query.status,
        due: req.query.due,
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
      const task = await this.taskService.createTask(
        req.user.id,
        req.params.goalId,
        req.body || {},
      );
      res.status(201).json({ task });
    } catch (err) {
      next(err);
    }
  }

  async get(req, res, next) {
    try {
      const task = await this.taskService.getTask(req.user.id, req.params.id);
      res.json({ task });
    } catch (err) {
      next(err);
    }
  }

  async update(req, res, next) {
    try {
      const task = await this.taskService.updateTask(req.user.id, req.params.id, req.body || {});
      res.json({ task });
    } catch (err) {
      next(err);
    }
  }

  async remove(req, res, next) {
    try {
      const result = await this.taskService.deleteTask(req.user.id, req.params.id);
      res.json(result);
    } catch (err) {
      next(err);
    }
  }
}

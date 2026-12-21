export class MilestoneController {
  constructor(milestoneService) {
    this.milestoneService = milestoneService;
    this.list = this.list.bind(this);
    this.create = this.create.bind(this);
    this.reorder = this.reorder.bind(this);
    this.get = this.get.bind(this);
    this.update = this.update.bind(this);
    this.remove = this.remove.bind(this);
  }

  async list(req, res, next) {
    try {
      const milestones = await this.milestoneService.listMilestones(req.user.id, req.params.goalId);
      res.json({ milestones });
    } catch (err) {
      next(err);
    }
  }

  async create(req, res, next) {
    try {
      const milestone = await this.milestoneService.createMilestone(
        req.user.id,
        req.params.goalId,
        req.body || {},
      );
      res.status(201).json({ milestone });
    } catch (err) {
      next(err);
    }
  }

  async reorder(req, res, next) {
    try {
      const milestones = await this.milestoneService.reorderMilestones(
        req.user.id,
        req.params.goalId,
        req.body || {},
      );
      res.json({ milestones });
    } catch (err) {
      next(err);
    }
  }

  async get(req, res, next) {
    try {
      const milestone = await this.milestoneService.getMilestone(req.user.id, req.params.id);
      res.json({ milestone });
    } catch (err) {
      next(err);
    }
  }

  async update(req, res, next) {
    try {
      const milestone = await this.milestoneService.updateMilestone(
        req.user.id,
        req.params.id,
        req.body || {},
      );
      res.json({ milestone });
    } catch (err) {
      next(err);
    }
  }

  async remove(req, res, next) {
    try {
      const result = await this.milestoneService.deleteMilestone(req.user.id, req.params.id);
      res.json(result);
    } catch (err) {
      next(err);
    }
  }
}

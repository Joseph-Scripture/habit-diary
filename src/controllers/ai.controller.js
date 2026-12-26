export class AiController {
  constructor(aiService) {
    this.aiService = aiService;
    this.suggest = this.suggest.bind(this);
  }

  async suggest(req, res, next) {
    try {
      const result = await this.aiService.suggest(req.user.id, {
        kind: req.body.kind,
        goalId: req.body.goalId,
        milestoneId: req.body.milestoneId,
      });
      res.json(result);
    } catch (err) { next(err); }
  }
}

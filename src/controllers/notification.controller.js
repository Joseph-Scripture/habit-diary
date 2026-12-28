export class NotificationController {
  constructor(notificationService) {
    this.notificationService = notificationService;
    this.getState = this.getState.bind(this);
    this.updatePreferences = this.updatePreferences.bind(this);
    this.subscribe = this.subscribe.bind(this);
    this.unsubscribe = this.unsubscribe.bind(this);
  }

  async getState(req, res, next) {
    try {
      res.json(await this.notificationService.getState(req.user.id));
    } catch (err) {
      next(err);
    }
  }

  async updatePreferences(req, res, next) {
    try {
      const preferences = await this.notificationService.updatePreferences(req.user.id, req.body || {});
      res.json({ preferences });
    } catch (err) {
      next(err);
    }
  }

  async subscribe(req, res, next) {
    try {
      const subscription = await this.notificationService.subscribe(
        req.user.id,
        req.sessionId,
        req.body || {},
        req.get("user-agent") || null,
      );
      res.status(201).json({ subscription });
    } catch (err) {
      next(err);
    }
  }

  async unsubscribe(req, res, next) {
    try {
      res.json(await this.notificationService.unsubscribe(req.user.id, req.params.id));
    } catch (err) {
      next(err);
    }
  }
}

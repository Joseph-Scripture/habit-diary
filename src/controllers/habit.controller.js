export class HabitController {
  constructor(habitService) {
    this.habitService = habitService;
    this.list = this.list.bind(this);
    this.create = this.create.bind(this);
    this.get = this.get.bind(this);
    this.update = this.update.bind(this);
    this.remove = this.remove.bind(this);
    this.updateMonth = this.updateMonth.bind(this);
    this.listSchedules = this.listSchedules.bind(this);
    this.addSchedule = this.addSchedule.bind(this);
    this.getEffectiveSchedule = this.getEffectiveSchedule.bind(this);
    this.updateSchedule = this.updateSchedule.bind(this);
    this.listCheckIns = this.listCheckIns.bind(this);
    this.getCheckIn = this.getCheckIn.bind(this);
    this.upsertCheckIn = this.upsertCheckIn.bind(this);
    this.deleteCheckIn = this.deleteCheckIn.bind(this);
    this.getProgress = this.getProgress.bind(this);
    this.getCalendar = this.getCalendar.bind(this);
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

  async listSchedules(req, res, next) {
    try {
      const schedules = await this.habitService.listSchedules(req.user.id, req.params.id);
      res.json({ schedules });
    } catch (err) {
      next(err);
    }
  }

  async addSchedule(req, res, next) {
    try {
      const schedule = await this.habitService.addScheduleVersion(
        req.user.id,
        req.params.id,
        req.body || {},
      );
      res.status(201).json({ schedule });
    } catch (err) {
      next(err);
    }
  }

  async getEffectiveSchedule(req, res, next) {
    try {
      const result = await this.habitService.getEffectiveSchedule(
        req.user.id,
        req.params.id,
        req.query.day,
      );
      res.json(result);
    } catch (err) {
      next(err);
    }
  }

  async updateSchedule(req, res, next) {
    try {
      const schedule = await this.habitService.updateTodaySchedule(
        req.user.id,
        req.params.id,
        req.params.effectiveFrom,
        req.body || {},
      );
      res.json({ schedule });
    } catch (err) {
      next(err);
    }
  }

  async getProgress(req, res, next) {
    try {
      const progress = await this.habitService.getProgress(req.user.id, req.params.id, {
        month: req.query.month,
      });
      res.json(progress);
    } catch (err) {
      next(err);
    }
  }

  async getCalendar(req, res, next) {
    try {
      const calendar = await this.habitService.getCalendar(req.user.id, req.params.id, {
        month: req.query.month,
      });
      res.json(calendar);
    } catch (err) {
      next(err);
    }
  }

  async listCheckIns(req, res, next) {
    try {
      const result = await this.habitService.listCheckIns(req.user.id, req.params.id, {
        from: req.query.from,
        to: req.query.to,
      });
      res.json(result);
    } catch (err) {
      next(err);
    }
  }

  async getCheckIn(req, res, next) {
    try {
      const habitId = req.params.habitId ?? req.params.id;
      const checkIn = await this.habitService.getCheckIn(
        req.user.id,
        habitId,
        req.params.day,
      );
      res.json({ checkIn });
    } catch (err) {
      next(err);
    }
  }

  async upsertCheckIn(req, res, next) {
    try {
      const habitId = req.params.habitId ?? req.params.id;
      const body = { ...(req.body || {}) };
      if (req.params.day !== undefined) body.day = req.params.day;
      const checkIn = await this.habitService.upsertCheckIn(req.user.id, habitId, body);
      res.json({ checkIn });
    } catch (err) {
      next(err);
    }
  }

  async deleteCheckIn(req, res, next) {
    try {
      const habitId = req.params.habitId ?? req.params.id;
      const result = await this.habitService.deleteCheckIn(
        req.user.id,
        habitId,
        req.params.day,
      );
      res.json(result);
    } catch (err) {
      next(err);
    }
  }
}

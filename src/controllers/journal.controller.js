export class JournalController {
  constructor(journalService) {
    this.journalService = journalService;
    this.listMonth = this.listMonth.bind(this);
    this.getEntry = this.getEntry.bind(this);
    this.saveEntry = this.saveEntry.bind(this);
    this.saveEntryForDay = this.saveEntryForDay.bind(this);
    this.deleteEntry = this.deleteEntry.bind(this);
  }

  async listMonth(req, res, next) {
    try {
      res.json(await this.journalService.listMonth(req.user.id, req.query.month));
    } catch (err) { next(err); }
  }

  async getEntry(req, res, next) {
    try {
      const entry = await this.journalService.getEntry(req.user.id, req.params.day);
      res.json({ entry });
    } catch (err) { next(err); }
  }

  async saveEntry(req, res, next) {
    try {
      const entry = await this.journalService.saveEntry(req.user.id, req.body.day, req.body.body);
      res.json({ entry });
    } catch (err) { next(err); }
  }

  async saveEntryForDay(req, res, next) {
    try {
      const entry = await this.journalService.saveEntry(req.user.id, req.params.day, req.body.body);
      res.json({ entry });
    } catch (err) { next(err); }
  }

  async deleteEntry(req, res, next) {
    try {
      res.json(await this.journalService.deleteEntry(req.user.id, req.params.day));
    } catch (err) { next(err); }
  }
}

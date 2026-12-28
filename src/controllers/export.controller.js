export class ExportController {
  constructor(exportService) {
    this.exportService = exportService;
    this.download = this.download.bind(this);
  }

  async download(req, res, next) {
    try {
      const format = req.query.format || "json";
      const { filename, contentType, body } = await this.exportService.exportData(req.user.id, format);
      res.setHeader("Content-Type", contentType);
      res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
      res.setHeader("Cache-Control", "no-store");
      res.send(body);
    } catch (err) {
      next(err);
    }
  }
}

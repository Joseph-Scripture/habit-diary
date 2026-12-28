import { Router } from "express";
import { ExportController } from "../../controllers/export.controller.js";
import { authenticate } from "../../middlewares/authenticate.js";
import { validate, exportDataRules } from "../../middlewares/validate.js";

export function createExportRouter(exportService, limiters) {
  const router = Router();
  const ctrl = new ExportController(exportService);

  router.use(authenticate);

  /**
   * @openapi
   * /v1/me/export:
   *   get:
   *     tags: [Profile]
   *     summary: Export all account content as JSON or CSV ZIP
   *     description: >-
   *       Downloads the signed-in user's profile, goals, milestones, tasks,
   *       habits, schedules, monthly plans, check-ins, journal entries and
   *       notification preferences. `format=json` returns one complete JSON
   *       document; `format=csv` returns a ZIP archive containing one CSV per
   *       dataset. Secrets (password hash, push endpoints/keys, session tokens)
   *       are never included.
   *     operationId: exportData
   *     security:
   *       - sessionCookie: []
   *     parameters:
   *       - in: query
   *         name: format
   *         required: false
   *         schema:
   *           type: string
   *           enum: [json, csv]
   *           default: json
   *     responses:
   *       200:
   *         description: JSON export or ZIP archive download.
   *         content:
   *           application/json:
   *             schema: { type: object }
   *           application/zip:
   *             schema: { type: string, format: binary }
   *       401:
   *         $ref: '#/components/responses/Unauthenticated'
   *       422:
   *         $ref: '#/components/responses/ValidationError'
   *       429:
   *         $ref: '#/components/responses/RateLimited'
   */
  router.get("/", limiters.export, validate(...exportDataRules), ctrl.download);

  return router;
}

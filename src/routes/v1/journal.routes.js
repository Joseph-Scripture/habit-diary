import { Router } from "express";
import { JournalController } from "../../controllers/journal.controller.js";
import { authenticate } from "../../middlewares/authenticate.js";
import {
  validate,
  listJournalRules,
  getJournalDayRules,
  saveJournalRules,
  saveJournalForDayRules,
  deleteJournalDayRules,
} from "../../middlewares/validate.js";

export function createJournalRouter(journalService) {
  const router = Router();
  const ctrl = new JournalController(journalService);

  router.use(authenticate);

  /**
   * @openapi
   * /v1/journal:
   *   get:
   *     tags: [Journal]
   *     summary: List days with journal entries in a month
   *     description: >-
   *       Month view for the signed-in user: returns the diary days in the given month
   *       that have a journal entry, with their update timestamps. `month` defaults to
   *       the month of the user's current diary day (03:00 local rollover). Journal
   *       bodies are not included; fetch a single day to read the entry.
   *     operationId: listJournalMonth
   *     security:
   *       - sessionCookie: []
   *     parameters:
   *       - in: query
   *         name: month
   *         required: false
   *         schema: { type: string, pattern: '^\\d{4}-\\d{2}$', example: "2026-12" }
   *         description: Calendar month in YYYY-MM format; defaults to the current diary month.
   *     responses:
   *       200:
   *         description: Days with journal entries in the month.
   *         content:
   *           application/json:
   *             schema:
   *               $ref: '#/components/schemas/JournalMonthResponse'
   *       401:
   *         $ref: '#/components/responses/Unauthenticated'
   *       422:
   *         $ref: '#/components/responses/ValidationError'
   *       429:
   *         $ref: '#/components/responses/RateLimited'
   *   put:
   *     tags: [Journal]
   *     summary: Save today's journal entry (default diary day)
   *     description: >-
   *       Upserts the journal entry for the signed-in user, defaulting `day` to the
   *       current diary day. A non-blank `body` (max 20,000 characters) creates or
   *       replaces the entry; an empty or whitespace-only body deletes it and returns
   *       `{ "entry": null }`. Future diary days are rejected with
   *       `422 journal_day_in_future`; past days may be backfilled. `createdAt` is
   *       preserved on update.
   *     operationId: saveJournalEntryForDefaultDay
   *     security:
   *       - sessionCookie: []
   *     requestBody:
   *       required: true
   *       content:
   *         application/json:
   *           schema:
   *             $ref: '#/components/schemas/SaveJournalEntryRequest'
   *           example:
   *             body: "Woke up early and finished my run before work."
   *     responses:
   *       200:
   *         description: The saved entry, or null when the body cleared the entry.
   *         content:
   *           application/json:
   *             schema:
   *               $ref: '#/components/schemas/JournalEntryResponse'
   *       401:
   *         $ref: '#/components/responses/Unauthenticated'
   *       403:
   *         $ref: '#/components/responses/CsrfRejected'
   *       415:
   *         $ref: '#/components/responses/UnsupportedMediaType'
   *       422:
   *         $ref: '#/components/responses/ValidationError'
   *       429:
   *         $ref: '#/components/responses/RateLimited'
   */
  router.get("/", validate(...listJournalRules), ctrl.listMonth);
  router.put("/", validate(...saveJournalRules), ctrl.saveEntry);

  /**
   * @openapi
   * /v1/journal/{day}:
   *   get:
   *     tags: [Journal]
   *     summary: Get a journal entry for a day
   *     description: >-
   *       Returns the signed-in user's journal entry for the given diary day, or
   *       `{ "entry": null }` when no entry exists. Past days are readable; future
   *       diary days return `422 journal_day_in_future`. Another account's entries are
   *       never visible (entries are scoped by user).
   *     operationId: getJournalEntry
   *     security:
   *       - sessionCookie: []
   *     parameters:
   *       - $ref: '#/components/parameters/JournalDay'
   *     responses:
   *       200:
   *         description: The journal entry for the day, or null.
   *         content:
   *           application/json:
   *             schema:
   *               $ref: '#/components/schemas/JournalEntryResponse'
   *       401:
   *         $ref: '#/components/responses/Unauthenticated'
   *       422:
   *         $ref: '#/components/responses/ValidationError'
   *       429:
   *         $ref: '#/components/responses/RateLimited'
   *   put:
   *     tags: [Journal]
   *     summary: Save or clear a journal entry for a day
   *     description: >-
   *       Upserts the signed-in user's journal entry for the path day. A non-blank
   *       `body` (max 20,000 characters) creates or replaces the entry with
   *       `createdAt` preserved; an empty or whitespace-only body deletes the entry
   *       and returns `{ "entry": null }`. Future diary days are rejected with
   *       `422 journal_day_in_future`; past days may be backfilled.
   *     operationId: saveJournalEntry
   *     security:
   *       - sessionCookie: []
   *     parameters:
   *       - $ref: '#/components/parameters/JournalDay'
   *     requestBody:
   *       required: true
   *       content:
   *         application/json:
   *           schema:
   *             $ref: '#/components/schemas/SaveJournalEntryRequest'
   *           example:
   *             body: "A short note about the day."
   *     responses:
   *       200:
   *         description: The saved entry, or null when the body cleared the entry.
   *         content:
   *           application/json:
   *             schema:
   *               $ref: '#/components/schemas/JournalEntryResponse'
   *       401:
   *         $ref: '#/components/responses/Unauthenticated'
   *       403:
   *         $ref: '#/components/responses/CsrfRejected'
   *       415:
   *         $ref: '#/components/responses/UnsupportedMediaType'
   *       422:
   *         $ref: '#/components/responses/ValidationError'
   *       429:
   *         $ref: '#/components/responses/RateLimited'
   *   delete:
   *     tags: [Journal]
   *     summary: Delete a journal entry
   *     description: >-
   *       Deletes the signed-in user's journal entry for the given diary day. Returns
   *       `404 not_found` when no entry exists for that day.
   *     operationId: deleteJournalEntry
   *     security:
   *       - sessionCookie: []
   *     parameters:
   *       - $ref: '#/components/parameters/JournalDay'
   *     responses:
   *       200:
   *         description: The entry was deleted.
   *         content:
   *           application/json:
   *             schema:
   *               $ref: '#/components/schemas/MessageResponse'
   *             example:
   *               message: Journal entry deleted.
   *       401:
   *         $ref: '#/components/responses/Unauthenticated'
   *       403:
   *         $ref: '#/components/responses/CsrfRejected'
   *       404:
   *         $ref: '#/components/responses/NotFound'
   *       422:
   *         $ref: '#/components/responses/ValidationError'
   *       429:
   *         $ref: '#/components/responses/RateLimited'
   */
  router.get("/:day", validate(...getJournalDayRules), ctrl.getEntry);
  router.put("/:day", validate(...saveJournalForDayRules), ctrl.saveEntryForDay);
  router.delete("/:day", validate(...deleteJournalDayRules), ctrl.deleteEntry);

  return router;
}

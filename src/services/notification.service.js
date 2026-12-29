import { AppError } from "../lib/app-error.js";
import { logger } from "../config/logger.js";
import { hashToken } from "../lib/crypto.js";
import { notFound } from "../lib/input-rules.js";

const DEFAULT_PREFERENCES = {
  dailyReminderEnabled: false,
  dailyReminderMinutes: 540,
  weeklyReviewEnabled: false,
  weeklyReviewDay: 7,
  weeklyReviewMinutes: 600,
};

const DELIVERY_RETENTION_DAYS = 90;
const DAY_MS = 24 * 60 * 60 * 1000;

function emptyDispatchStats() {
  return {
    sent: 0,
    failed: 0,
    removed: 0,
    skipped: 0,
    emailsSent: 0,
    emailsFailed: 0,
    emailsSkipped: 0,
  };
}

const fieldError = (field, message) =>
  new AppError({
    statusCode: 422,
    code: "validation_error",
    message: "The request contains invalid data.",
    details: { fieldErrors: { [field]: [message] } },
  });

function minutesToTime(minutes) {
  const safe = Number.isInteger(minutes) ? Math.min(Math.max(minutes, 0), 1439) : 0;
  return `${String(Math.floor(safe / 60)).padStart(2, "0")}:${String(safe % 60).padStart(2, "0")}`;
}

function parseTime(value, field) {
  if (typeof value !== "string" || !/^([01]\d|2[0-3]):[0-5]\d$/.test(value.trim())) {
    throw fieldError(field, `${field} must be a valid time in HH:MM format.`);
  }
  const [hours, minutes] = value.trim().split(":").map(Number);
  return hours * 60 + minutes;
}

function serializePreferences(row) {
  const prefs = row || DEFAULT_PREFERENCES;
  return {
    dailyReminderEnabled: Boolean(prefs.dailyReminderEnabled),
    dailyReminderTime: minutesToTime(prefs.dailyReminderMinutes),
    weeklyReviewEnabled: Boolean(prefs.weeklyReviewEnabled),
    weeklyReviewDay: prefs.weeklyReviewDay ?? 7,
    weeklyReviewTime: minutesToTime(prefs.weeklyReviewMinutes),
  };
}

function serializeSubscription(sub) {
  return {
    id: sub.id,
    createdAt: sub.createdAt,
    lastUsedAt: sub.lastUsedAt ?? null,
    userAgent: sub.userAgent ?? null,
  };
}

function validateEndpoint(value) {
  if (typeof value !== "string") throw fieldError("endpoint", "Endpoint must be a string.");
  const endpoint = value.trim();
  if (endpoint.length < 1 || endpoint.length > 2048) {
    throw fieldError("endpoint", "Endpoint must be between 1 and 2048 characters.");
  }
  let url;
  try {
    url = new URL(endpoint);
  } catch {
    throw fieldError("endpoint", "Endpoint must be a valid URL.");
  }
  const isLocalHttp = url.protocol === "http:" && ["localhost", "127.0.0.1"].includes(url.hostname);
  if (url.protocol !== "https:" && !isLocalHttp) {
    throw fieldError("endpoint", "Endpoint must use HTTPS.");
  }
  return endpoint;
}

function validateKey(value, field) {
  if (typeof value !== "string") throw fieldError(field, `${field} must be a string.`);
  const key = value.trim();
  if (key.length < 1 || key.length > 512) {
    throw fieldError(field, `${field} must be between 1 and 512 characters.`);
  }
  return key;
}

function buildReminderPayload(locale, kind, { pending = 0 } = {}) {
  const isFr = locale === "fr";
  if (kind === "weekly_review") {
    return {
      title: "Habit Diary",
      body: isFr
        ? "Prenez quelques minutes pour revoir votre semaine et écrire dans votre journal."
        : "Take a few minutes to review your week and write in your journal.",
      url: "/journal",
      tag: "weekly_review",
    };
  }
  const body = isFr
    ? pending === 1
      ? "Vous avez 1 habitude à valider aujourd’hui."
      : `Vous avez ${pending} habitudes à valider aujourd’hui.`
    : pending === 1
      ? "You have 1 habit to check in today."
      : `You have ${pending} habits to check in today.`;
  return {
    title: "Habit Diary",
    body,
    url: "/",
    tag: "daily_reminder",
  };
}

export class NotificationService {
  constructor(
    notificationRepo,
    authRepo,
    todayService,
    pushSender,
    env = {},
    { now = () => new Date(), mailer = null } = {},
  ) {
    this.notificationRepo = notificationRepo;
    this.authRepo = authRepo;
    this.todayService = todayService;
    this.pushSender = pushSender;
    this.env = env;
    this.now = now;
    this.mailer = mailer;
    this._dispatching = false;
  }

  get pushEnabled() {
    return Boolean(this.env.PUSH_ENABLED);
  }

  get emailRemindersEnabled() {
    return Boolean(
      this.mailer &&
        typeof this.notificationRepo.listDueEmailReminders === "function" &&
        (typeof this.mailer.sendDailyReminderEmail === "function" ||
          typeof this.mailer.sendWeeklyReviewEmail === "function"),
    );
  }

  async getState(userId) {
    return this.authRepo.withUser(userId, async () => {
      const [prefs, subscriptions] = await Promise.all([
        this.notificationRepo.getPreferences(userId),
        this.notificationRepo.listSubscriptions(userId),
      ]);
      return {
        pushEnabled: this.pushEnabled,
        publicKey: this.pushEnabled ? this.env.VAPID_PUBLIC_KEY : null,
        preferences: serializePreferences(prefs),
        subscriptions: subscriptions.map(serializeSubscription),
      };
    });
  }

  async updatePreferences(userId, changes = {}) {
    const data = {};
    const hasOwn = (key) => Object.prototype.hasOwnProperty.call(changes, key);

    if (hasOwn("dailyReminderEnabled")) {
      if (typeof changes.dailyReminderEnabled !== "boolean") {
        throw fieldError("dailyReminderEnabled", "dailyReminderEnabled must be a boolean.");
      }
      data.dailyReminderEnabled = changes.dailyReminderEnabled;
    }
    if (hasOwn("weeklyReviewEnabled")) {
      if (typeof changes.weeklyReviewEnabled !== "boolean") {
        throw fieldError("weeklyReviewEnabled", "weeklyReviewEnabled must be a boolean.");
      }
      data.weeklyReviewEnabled = changes.weeklyReviewEnabled;
    }
    if (hasOwn("dailyReminderTime")) {
      data.dailyReminderMinutes = parseTime(changes.dailyReminderTime, "dailyReminderTime");
    }
    if (hasOwn("weeklyReviewTime")) {
      data.weeklyReviewMinutes = parseTime(changes.weeklyReviewTime, "weeklyReviewTime");
    }
    if (hasOwn("weeklyReviewDay")) {
      const day = changes.weeklyReviewDay;
      if (!Number.isInteger(day) || day < 1 || day > 7) {
        throw fieldError("weeklyReviewDay", "weeklyReviewDay must be an integer between 1 and 7.");
      }
      data.weeklyReviewDay = day;
    }

    if (Object.keys(data).length === 0) {
      throw fieldError("request", "At least one notification preference field must be provided.");
    }

    return this.authRepo.withUser(userId, async () => {
      const saved = await this.notificationRepo.upsertPreferences(userId, data);
      return serializePreferences(saved);
    });
  }

  async subscribe(userId, sessionId, payload = {}, userAgent = null) {
    if (!this.pushEnabled) {
      throw new AppError({
        statusCode: 503,
        code: "push_disabled",
        message: "Push notifications are not enabled on this server.",
      });
    }
    if (!sessionId) {
      throw new AppError({ statusCode: 401, code: "unauthenticated", message: "Authentication required." });
    }

    const endpoint = validateEndpoint(payload.endpoint);
    const keys = payload.keys && typeof payload.keys === "object" ? payload.keys : {};
    const p256dh = validateKey(keys.p256dh, "keys.p256dh");
    const auth = validateKey(keys.auth, "keys.auth");
    const endpointHash = hashToken(endpoint);
    const userAgentValue = typeof userAgent === "string" && userAgent.trim()
      ? userAgent.trim().slice(0, 512)
      : null;

    return this.authRepo.withUser(userId, async () => {
      const id = await this.notificationRepo.upsertSubscription({
        userId,
        sessionId,
        endpoint,
        endpointHash,
        p256dh,
        auth,
        userAgent: userAgentValue,
      });
      const sub = await this.notificationRepo.findSubscriptionById(userId, id);
      return serializeSubscription(sub || { id, createdAt: null, lastUsedAt: null, userAgent: userAgentValue });
    });
  }

  async unsubscribe(userId, subscriptionId) {
    const result = await this.authRepo.withUser(userId, () =>
      this.notificationRepo.deleteSubscription(userId, subscriptionId),
    );
    if (!result?.count) throw notFound("Push subscription not found.");
    return { message: "Push subscription removed." };
  }

  async _dispatchDailyPending(userId) {
    const today = await this.todayService.getToday(userId);
    return (today?.habits || []).filter((habit) => {
      const status = habit.todayCheckIn?.status;
      return status !== "done" && status !== "skipped";
    }).length;
  }

  async _dispatchPushReminders(now, stats) {
    const due = await this.notificationRepo.listDueReminders(
      now,
      this.env.PUSH_DISPATCH_WINDOW_SECONDS ?? 90,
    );

    for (const reminder of due) {
      try {
        await this.authRepo.withUser(reminder.userId, async () => {
          const subscriptions = await this.notificationRepo.listSubscriptions(reminder.userId);
          if (subscriptions.length === 0) return;

          let pending = 0;
          if (reminder.kind === "daily_reminder") {
            pending = await this._dispatchDailyPending(reminder.userId);
            if (pending === 0) {
              stats.skipped += 1;
              return;
            }
          }

          const payload = buildReminderPayload(reminder.locale, reminder.kind, { pending });

          for (const subscription of subscriptions) {
            const claimed = await this.notificationRepo.claimDelivery({
              userId: reminder.userId,
              endpointHash: subscription.endpointHash,
              kind: reminder.kind,
              periodKey: reminder.periodKey,
              now,
            });
            if (!claimed) continue;

            try {
              await this.pushSender.sendNotification(subscription, payload);
              stats.sent += 1;
              await this.notificationRepo.touchSubscription(subscription.id, now).catch(() => {});
            } catch (err) {
              const statusCode = err?.statusCode ?? err?.status;
              if (statusCode === 404 || statusCode === 410) {
                await this.notificationRepo.deleteSubscription(reminder.userId, subscription.id).catch(() => {});
                stats.removed += 1;
              } else {
                await this.notificationRepo.releaseDelivery({
                  userId: reminder.userId,
                  endpointHash: subscription.endpointHash,
                  kind: reminder.kind,
                  periodKey: reminder.periodKey,
                }).catch(() => {});
                stats.failed += 1;
                logger.warn("Push notification delivery failed", {
                  userId: reminder.userId,
                  kind: reminder.kind,
                  statusCode: statusCode ?? null,
                  message: err?.message ?? "unknown error",
                });
              }
            }
          }
        });
      } catch (err) {
        stats.failed += 1;
        logger.error("Push reminder dispatch failed", {
          userId: reminder.userId,
          kind: reminder.kind,
          message: err?.message ?? "unknown error",
        });
      }
    }

    try {
      await this.notificationRepo.purgeDeliveries(
        new Date(now.getTime() - DELIVERY_RETENTION_DAYS * DAY_MS),
      );
    } catch {
      // Non-critical cleanup; delivery log is also removed on account delete.
    }
  }

  async _dispatchEmailReminder(reminder, now, stats) {
    const send =
      reminder.kind === "daily_reminder"
        ? this.mailer.sendDailyReminderEmail?.bind(this.mailer)
        : reminder.kind === "weekly_review"
          ? this.mailer.sendWeeklyReviewEmail?.bind(this.mailer)
          : null;
    if (!send) return;

    let pending = 0;
    if (reminder.kind === "daily_reminder") {
      pending = await this.authRepo.withUser(reminder.userId, () =>
        this._dispatchDailyPending(reminder.userId),
      );
      if (pending === 0) {
        stats.emailsSkipped += 1;
        return;
      }
    }

    const claimed = await this.authRepo.withUser(reminder.userId, () =>
      this.notificationRepo.claimEmailDelivery({
        userId: reminder.userId,
        kind: reminder.kind,
        periodKey: reminder.periodKey,
        now,
      }),
    );
    if (!claimed) return;

    try {
      const base = {
        env: this.env,
        to: reminder.email,
        name: reminder.name ?? null,
        locale: reminder.locale,
      };
      if (reminder.kind === "daily_reminder") {
        await send({ ...base, pending });
      } else {
        await send(base);
      }
      stats.emailsSent += 1;
    } catch (err) {
      await this.authRepo
        .withUser(reminder.userId, () =>
          this.notificationRepo.releaseEmailDelivery({
            userId: reminder.userId,
            kind: reminder.kind,
            periodKey: reminder.periodKey,
          }),
        )
        .catch(() => {});
      stats.emailsFailed += 1;
      logger.warn("Reminder email delivery failed", {
        userId: reminder.userId,
        kind: reminder.kind,
        statusCode: err?.status ?? null,
        message: err?.message ?? "unknown error",
      });
    }
  }

  async _dispatchEmailReminders(now, stats) {
    const due = await this.notificationRepo.listDueEmailReminders(
      now,
      this.env.PUSH_DISPATCH_WINDOW_SECONDS ?? 90,
    );

    for (const reminder of due) {
      try {
        await this._dispatchEmailReminder(reminder, now, stats);
      } catch (err) {
        stats.emailsFailed += 1;
        logger.error("Reminder email dispatch failed", {
          userId: reminder.userId,
          kind: reminder.kind,
          message: err?.message ?? "unknown error",
        });
      }
    }

    try {
      await this.notificationRepo.purgeEmailDeliveries(
        new Date(now.getTime() - DELIVERY_RETENTION_DAYS * DAY_MS),
      );
    } catch {
      // Non-critical cleanup; delivery log is also removed on account delete.
    }
  }

  async dispatchDue(now = this.now()) {
    if (this._dispatching) return emptyDispatchStats();
    this._dispatching = true;
    const stats = emptyDispatchStats();

    try {
      if (this.pushEnabled) {
        try {
          await this._dispatchPushReminders(now, stats);
        } catch (err) {
          logger.error("Push reminder scan failed", {
            message: err?.message ?? "unknown error",
          });
        }
      }
      if (this.emailRemindersEnabled) {
        try {
          await this._dispatchEmailReminders(now, stats);
        } catch (err) {
          logger.error("Reminder email scan failed", {
            message: err?.message ?? "unknown error",
          });
        }
      }
      return stats;
    } finally {
      this._dispatching = false;
    }
  }
}

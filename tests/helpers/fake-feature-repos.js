import { randomUUID } from "node:crypto";

// In-memory stand-in for NotificationRepository (no PostgreSQL needed).
export class FakeNotificationRepo {
  constructor() {
    this.preferences = new Map(); // userId -> row
    this.subscriptions = new Map(); // id -> row
    this.deliveries = new Set(); // endpointHash|kind|periodKey
    this.dueReminders = [];
    this.purgedBefore = [];
    this.emailDeliveries = new Set(); // userId|kind|periodKey
    this.dueEmailReminders = [];
    this.purgedEmailBefore = [];
  }

  async getPreferences(userId) {
    const row = this.preferences.get(userId);
    return row ? { ...row } : null;
  }

  async upsertPreferences(userId, data) {
    const existing = this.preferences.get(userId) || {
      userId,
      dailyReminderEnabled: false,
      dailyReminderMinutes: 540,
      weeklyReviewEnabled: false,
      weeklyReviewDay: 7,
      weeklyReviewMinutes: 600,
      createdAt: new Date(),
    };
    const row = { ...existing, ...data, userId, updatedAt: new Date() };
    this.preferences.set(userId, row);
    return { ...row };
  }

  async listSubscriptions(userId) {
    return [...this.subscriptions.values()]
      .filter((sub) => sub.userId === userId)
      .sort((a, b) => b.createdAt - a.createdAt)
      .map((sub) => ({ ...sub }));
  }

  async findSubscriptionById(userId, id) {
    const sub = this.subscriptions.get(id);
    if (!sub || sub.userId !== userId) return null;
    return { ...sub };
  }

  async upsertSubscription({ userId, sessionId, endpoint, endpointHash, p256dh, auth, userAgent }) {
    const existing = [...this.subscriptions.values()].find((s) => s.endpointHash === endpointHash);
    const id = existing?.id || randomUUID();
    const row = {
      id,
      userId,
      sessionId,
      endpoint,
      endpointHash,
      p256dh,
      auth,
      userAgent: userAgent ?? null,
      createdAt: new Date(),
      lastUsedAt: null,
    };
    this.subscriptions.set(id, row);
    return id;
  }

  async deleteSubscription(userId, id) {
    const sub = this.subscriptions.get(id);
    if (!sub || sub.userId !== userId) return { count: 0 };
    this.subscriptions.delete(id);
    return { count: 1 };
  }

  async touchSubscription(id, now) {
    const sub = this.subscriptions.get(id);
    if (sub) sub.lastUsedAt = now;
    return sub ? { ...sub } : null;
  }

  async claimDelivery({ userId, endpointHash, kind, periodKey, now }) {
    const key = `${endpointHash}|${kind}|${periodKey}`;
    if (this.deliveries.has(key)) return false;
    this.deliveries.add(key);
    this.lastClaim = { userId, endpointHash, kind, periodKey, now };
    return true;
  }

  async releaseDelivery({ endpointHash, kind, periodKey }) {
    this.deliveries.delete(`${endpointHash}|${kind}|${periodKey}`);
    return { count: 1 };
  }

  async listDueReminders(now, windowSeconds) {
    this.lastDueArgs = { now, windowSeconds };
    return this.dueReminders.map((row) => ({ ...row }));
  }

  async purgeDeliveries(before) {
    this.purgedBefore.push(before);
    return 0;
  }

  async listDueEmailReminders(now, windowSeconds) {
    this.lastEmailDueArgs = { now, windowSeconds };
    return this.dueEmailReminders.map((row) => ({ ...row }));
  }

  async claimEmailDelivery({ userId, kind, periodKey, now }) {
    const key = `${userId}|${kind}|${periodKey}`;
    if (this.emailDeliveries.has(key)) return false;
    this.emailDeliveries.add(key);
    this.lastEmailClaim = { userId, kind, periodKey, now };
    return true;
  }

  async releaseEmailDelivery({ userId, kind, periodKey }) {
    this.emailDeliveries.delete(`${userId}|${kind}|${periodKey}`);
    return { count: 1 };
  }

  async purgeEmailDeliveries(before) {
    this.purgedEmailBefore.push(before);
    return 0;
  }

  seedSubscription(sub) {
    const now = new Date();
    const row = {
      id: sub.id || randomUUID(),
      userId: sub.userId,
      sessionId: sub.sessionId || randomUUID(),
      endpoint: sub.endpoint || `https://push.example/${randomUUID()}`,
      endpointHash: sub.endpointHash || "a".repeat(64),
      p256dh: sub.p256dh || "p256dh-key",
      auth: sub.auth || "auth-key",
      userAgent: sub.userAgent || null,
      createdAt: sub.createdAt || now,
      lastUsedAt: sub.lastUsedAt || null,
    };
    this.subscriptions.set(row.id, row);
    return { ...row };
  }
}

export class FakeExportRepo {
  constructor(content = {}) {
    this.content = content;
  }

  async findUserContent(_userId) {
    return {
      goals: this.content.goals || [],
      journalEntries: this.content.journalEntries || [],
      notificationPreferences: this.content.notificationPreferences || null,
    };
  }
}

export class FakeAnalyticsRepo {
  constructor(content = {}) {
    this.goals = content.goals || [];
    this.journalEntries = content.journalEntries || [];
  }

  async findInsightsData(_userId, { fromDay, toDay }) {
    return {
      goals: this.goals.map((goal) => ({
        ...goal,
        habits: (goal.habits || []).map((habit) => ({
          ...habit,
          goal: { archivedAt: goal.archivedAt },
        })),
      })),
      journalEntries: this.journalEntries.filter((entry) => {
        const day = new Date(entry.day).toISOString().slice(0, 10);
        return day >= fromDay && day <= toDay;
      }),
    };
  }
}

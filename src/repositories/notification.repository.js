export class NotificationRepository {
  constructor(db) {
    this.db = db;
  }

  // ── Preferences ───────────────────────────────────────────────────────────

  getPreferences(userId) {
    return this.db.notificationPreference.findUnique({ where: { userId } });
  }

  upsertPreferences(userId, data) {
    return this.db.notificationPreference.upsert({
      where: { userId },
      create: { userId, ...data },
      update: data,
    });
  }

  // ── Push subscriptions ────────────────────────────────────────────────────

  listSubscriptions(userId) {
    return this.db.pushSubscription.findMany({
      where: { userId },
      orderBy: [{ createdAt: "desc" }, { id: "asc" }],
    });
  }

  findSubscriptionById(userId, id) {
    return this.db.pushSubscription.findFirst({ where: { id, userId } });
  }

  async upsertSubscription({
    userId,
    sessionId,
    endpoint,
    endpointHash,
    p256dh,
    auth,
    userAgent,
  }) {
    const rows = await this.db.$queryRaw`
      SELECT id FROM push_upsert_subscription(
        ${userId}::uuid,
        ${sessionId}::uuid,
        ${endpoint},
        ${endpointHash},
        ${p256dh},
        ${auth},
        ${userAgent || null}::varchar
      )
    `;
    return rows[0]?.id ?? null;
  }

  deleteSubscription(userId, id) {
    return this.db.pushSubscription.deleteMany({ where: { id, userId } });
  }

  touchSubscription(id, now) {
    return this.db.pushSubscription.update({ where: { id }, data: { lastUsedAt: now } });
  }

  // ── Delivery dedupe / scheduler ───────────────────────────────────────────

  async claimDelivery({ userId, endpointHash, kind, periodKey, now }) {
    const rows = await this.db.$queryRaw`
      INSERT INTO push_deliveries (user_id, endpoint_hash, kind, period_key, sent_at)
      VALUES (${userId}::uuid, ${endpointHash}, ${kind}, ${periodKey}, ${now})
      ON CONFLICT (endpoint_hash, kind, period_key) DO NOTHING
      RETURNING id
    `;
    return rows.length > 0;
  }

  releaseDelivery({ userId, endpointHash, kind, periodKey }) {
    return this.db.pushDelivery.deleteMany({
      where: { userId, endpointHash, kind, periodKey },
    });
  }

  async listDueReminders(now, windowSeconds) {
    const rows = await this.db.$queryRaw`
      SELECT user_id, locale::text AS locale, timezone, kind, period_key, scheduled_for
      FROM push_due_reminders(${now}, ${windowSeconds})
    `;
    return rows.map((row) => ({
      userId: row.user_id,
      locale: row.locale,
      timezone: row.timezone,
      kind: row.kind,
      periodKey: row.period_key,
      scheduledFor: row.scheduled_for,
    }));
  }

  async purgeDeliveries(before) {
    const rows = await this.db.$queryRaw`
      SELECT push_purge_deliveries(${before}) AS deleted
    `;
    return Number(rows[0]?.deleted ?? 0);
  }
}

// AI request metadata: per-call logging (FR-AI-02), the per-user quota windows
// (FR-AI-03) and the global spend guard (FR-AI-04). User-scoped reads/writes go
// through RLS; the cross-tenant spend sum and the retention purge use narrow
// SECURITY DEFINER functions.
export class AiRequestRepository {
  constructor(db) {
    this.db = db;
  }

  logCall({ userId, kind, model = null, inputTokens = null, outputTokens = null, costUsd = null }) {
    return this.db.aiRequest.create({
      data: { userId, kind, model, inputTokens, outputTokens, costUsd },
    });
  }

  countSince(userId, since, { kind } = {}) {
    return this.db.aiRequest.count({
      where: {
        userId,
        createdAt: { gte: since },
        ...(kind ? { kind } : {}),
      },
    });
  }

  async sumCostSince(since) {
    const rows = await this.db.$queryRaw`
      SELECT ai_spend_since(${since}) AS spend
    `;
    return Number(rows[0]?.spend ?? 0);
  }

  // Delete AI request metadata older than the retention cutoff in bounded
  // batches. Retention spans all tenants, so each batch goes through a narrow
  // SECURITY DEFINER function; partial runs are safe to retry.
  async purgeOlderThan(cutoff, { batchSize = 1000 } = {}) {
    let deleted = 0;

    while (true) {
      const rows = await this.db.$queryRaw`
        SELECT retention_purge_ai_requests(${cutoff}, ${batchSize}) AS deleted
      `;
      const count = Number(rows[0]?.deleted ?? 0);
      deleted += count;

      if (count < batchSize) break;
    }

    return deleted;
  }
}

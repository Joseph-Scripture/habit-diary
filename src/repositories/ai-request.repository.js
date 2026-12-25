// Delete AI request metadata older than the retention cutoff in bounded
// batches. Retention spans all tenants, so each batch goes through a narrow
// SECURITY DEFINER function; partial runs are safe to retry.
export class AiRequestRepository {
  constructor(db) {
    this.db = db;
  }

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

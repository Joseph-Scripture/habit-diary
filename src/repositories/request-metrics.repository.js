export class RequestMetricsRepository {
  constructor(db) {
    this.db = db;
  }

  // Batched atomic increments through a SECURITY DEFINER function. The runtime
  // role has no direct table privileges on request_metrics.
  async record(rows) {
    if (!Array.isArray(rows) || rows.length === 0) return 0;
    const result = await this.db.$queryRaw`
      SELECT request_metrics_record(${JSON.stringify(rows)}::jsonb) AS recorded
    `;
    return Number(result[0]?.recorded ?? 0);
  }

  async purgeOlderThan(before) {
    const rows = await this.db.$queryRaw`
      SELECT request_metrics_purge(${before}) AS deleted
    `;
    return Number(rows[0]?.deleted ?? 0);
  }
}

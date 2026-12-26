// In-memory stand-in for AiRequestRepository (no PostgreSQL needed for tests).
export class FakeAiRequestRepo {
  constructor() {
    this.rows = new Map();
    this.nextId = 1;
    this.batchSizes = [];
  }

  seed({
    userId = "user-1",
    kind = "suggestion",
    createdAt = new Date(),
    model = null,
    inputTokens = null,
    outputTokens = null,
    costUsd = null,
  } = {}) {
    const row = {
      id: this.nextId++,
      userId,
      kind,
      model,
      inputTokens,
      outputTokens,
      costUsd,
      createdAt: new Date(createdAt),
    };
    this.rows.set(row.id, row);
    return { ...row };
  }

  async logCall({
    userId,
    kind,
    model = null,
    inputTokens = null,
    outputTokens = null,
    costUsd = null,
    createdAt = new Date(),
  }) {
    return this.seed({ userId, kind, model, inputTokens, outputTokens, costUsd, createdAt });
  }

  async countSince(userId, since, { kind } = {}) {
    return [...this.rows.values()].filter((row) =>
      row.userId === userId
      && row.createdAt >= since
      && (!kind || row.kind === kind)).length;
  }

  async sumCostSince(since) {
    return [...this.rows.values()]
      .filter((row) => row.createdAt >= since)
      .reduce((sum, row) => sum + (row.costUsd === null ? 0 : Number(row.costUsd)), 0);
  }

  async purgeOlderThan(cutoff, { batchSize = 1000 } = {}) {
    let deleted = 0;
    while (true) {
      const batch = [...this.rows.values()]
        .filter((row) => row.createdAt < cutoff)
        .sort((a, b) => a.id - b.id)
        .slice(0, batchSize);
      if (batch.length === 0) break;
      this.batchSizes.push(batch.length);
      for (const row of batch) this.rows.delete(row.id);
      deleted += batch.length;
      if (batch.length < batchSize) break;
    }
    return deleted;
  }
}

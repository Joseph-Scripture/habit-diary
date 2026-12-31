const DAY_MS = 24 * 60 * 60 * 1000;
const DEFAULT_RETENTION_DAYS = 180;
const DEFAULT_BATCH_SIZE = 1000;

export class RetentionService {
  constructor(
    authRepo,
    aiRequestRepo,
    {
      retentionDays = DEFAULT_RETENTION_DAYS,
      batchSize = DEFAULT_BATCH_SIZE,
      now = () => new Date(),
      metricsRepository = null,
      metricsRetentionDays = 30,
    } = {},
  ) {
    this.authRepo = authRepo;
    this.aiRequestRepo = aiRequestRepo;
    this.retentionDays = retentionDays;
    this.batchSize = batchSize;
    this.now = now;
    this.metricsRepository = metricsRepository;
    this.metricsRetentionDays = metricsRetentionDays;
  }

  // Idempotent maintenance run: expired auth rows, AI request metadata older
  // than its configured window, and request metric buckets when a metrics
  // repository is wired. Returns counts only; callers log the counts and never
  // row contents.
  async run() {
    const now = this.now();
    const cutoff = new Date(now.getTime() - this.retentionDays * DAY_MS);

    const [auth, aiRequests] = await Promise.all([
      this.authRepo.purgeExpired(now),
      this.aiRequestRepo.purgeOlderThan(cutoff, { batchSize: this.batchSize }),
    ]);

    const counts = {
      sessions: auth.sessions,
      passwordResets: auth.passwordResets,
      aiRequests,
    };

    if (this.metricsRepository) {
      const metricsCutoff = new Date(now.getTime() - this.metricsRetentionDays * DAY_MS);
      counts.requestMetrics = await this.metricsRepository.purgeOlderThan(metricsCutoff);
    }

    return counts;
  }
}

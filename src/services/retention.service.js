const DAY_MS = 24 * 60 * 60 * 1000;
const DEFAULT_RETENTION_DAYS = 180;
const DEFAULT_BATCH_SIZE = 1000;

export class RetentionService {
  constructor(
    authRepo,
    aiRequestRepo,
    { retentionDays = DEFAULT_RETENTION_DAYS, batchSize = DEFAULT_BATCH_SIZE, now = () => new Date() } = {},
  ) {
    this.authRepo = authRepo;
    this.aiRequestRepo = aiRequestRepo;
    this.retentionDays = retentionDays;
    this.batchSize = batchSize;
    this.now = now;
  }

  // Idempotent maintenance run: expired auth rows plus AI request metadata
  // older than the configured retention window (default 180 days). Returns
  // counts only; callers log the counts and never row contents.
  async run() {
    const now = this.now();
    const cutoff = new Date(now.getTime() - this.retentionDays * DAY_MS);

    const [auth, aiRequests] = await Promise.all([
      this.authRepo.purgeExpired(now),
      this.aiRequestRepo.purgeOlderThan(cutoff, { batchSize: this.batchSize }),
    ]);

    return {
      sessions: auth.sessions,
      passwordResets: auth.passwordResets,
      aiRequests,
    };
  }
}

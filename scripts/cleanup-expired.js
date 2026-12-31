// One-off retention purge: expired sessions/password resets, AI request
// metadata older than AI_REQUEST_RETENTION_DAYS, and request metric buckets
// older than REQUEST_METRICS_RETENTION_DAYS.
// The server also runs this on a timer (CLEANUP_INTERVAL_SECONDS); this script
// is for cron/scheduled deployments that prefer an external trigger.
import { loadEnv } from "../src/config/env.js";
import { logger } from "../src/config/logger.js";
import { getDatabaseClient } from "../src/db/prisma.js";
import { AuthRepository } from "../src/repositories/auth.repository.js";
import { AiRequestRepository } from "../src/repositories/ai-request.repository.js";
import { RequestMetricsRepository } from "../src/repositories/request-metrics.repository.js";
import { RetentionService } from "../src/services/retention.service.js";

const env = loadEnv();
// Use the restricted runtime connection, not the migration owner: cleanup uses
// narrow SECURITY DEFINER functions and needs no RLS bypass privileges.
const db = getDatabaseClient(env.DATABASE_URL_POOLED);
const retentionService = new RetentionService(
  new AuthRepository(db),
  new AiRequestRepository(db),
  {
    retentionDays: env.AI_REQUEST_RETENTION_DAYS,
    batchSize: env.AI_REQUEST_PURGE_BATCH_SIZE,
    metricsRepository: new RequestMetricsRepository(db),
    metricsRetentionDays: env.REQUEST_METRICS_RETENTION_DAYS,
  },
);

try {
  const counts = await retentionService.run();
  logger.info("Purged expired records", counts);
} catch (err) {
  logger.error("Failed to purge expired records", { message: err.message });
  process.exitCode = 1;
} finally {
  await db.$disconnect();
}

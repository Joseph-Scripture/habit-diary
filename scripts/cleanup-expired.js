// One-off purge of expired sessions, verification tokens and password resets.
// The server also runs this on a timer (CLEANUP_INTERVAL_SECONDS); this script
// is for cron/scheduled deployments that prefer an external trigger.
import { loadEnv } from "../src/config/env.js";
import { logger } from "../src/config/logger.js";
import { getDatabaseClient } from "../src/db/prisma.js";
import { AuthRepository } from "../src/repositories/auth.repository.js";
import { AuthService } from "../src/services/auth.service.js";

const env = loadEnv();
const db = getDatabaseClient(env.DATABASE_URL);
const authService = new AuthService(new AuthRepository(db), env);

try {
  const counts = await authService.cleanupExpired();
  logger.info("Purged expired auth records", counts);
} catch (err) {
  logger.error("Failed to purge expired auth records", { message: err.message });
  process.exitCode = 1;
} finally {
  await db.$disconnect();
}

import { loadEnv } from "./config/env.js";
import { logger } from "./config/logger.js";
import { getDatabaseClient } from "./db/prisma.js";
import { createApp } from "./app.js";

const env = loadEnv();
const db = getDatabaseClient(env.DATABASE_URL_POOLED);
const app = createApp({ db, env });

const server = app.listen(env.PORT, env.HOST, () => {
  logger.info("HTTP server listening", { host: env.HOST, port: env.PORT, env: env.NODE_ENV });
});

// Aggregate API traffic in memory and flush it to PostgreSQL periodically.
app.locals.metricsService.start();

server.on("error", (err) => {
  logger.fatal("Failed to start HTTP server", { message: err.message });
  process.exit(1);
});

// ── Periodic retention purge (expired auth rows + AI request metadata) ─────

async function runRetentionCleanup() {
  try {
    const counts = await app.locals.retentionService.run();
    if (counts.sessions || counts.passwordResets || counts.aiRequests || counts.requestMetrics) {
      logger.info("Purged expired records", counts);
    }
  } catch (err) {
    // Log counts/error only; retained rows never contain prompts or journal text.
    logger.error("Failed to purge expired records", { message: err.message });
  }
}

const cleanupTimer = setInterval(runRetentionCleanup, env.CLEANUP_INTERVAL_SECONDS * 1000);
cleanupTimer.unref();
runRetentionCleanup();

// ── Periodic reminder dispatch (email always; Web Push when enabled) ───────

let reminderTimer = null;
if (app.locals.notificationService) {
  const notificationService = app.locals.notificationService;
  async function runReminderDispatch() {
    try {
      const stats = await notificationService.dispatchDue();
      if (
        stats.sent ||
        stats.failed ||
        stats.removed ||
        stats.emailsSent ||
        stats.emailsFailed
      ) {
        logger.info("Reminder dispatch finished", stats);
      }
    } catch (err) {
      logger.error("Reminder dispatch failed", { message: err.message });
    }
  }
  reminderTimer = setInterval(runReminderDispatch, env.PUSH_DISPATCH_INTERVAL_SECONDS * 1000);
  reminderTimer.unref();
  runReminderDispatch();
}

// ── Graceful shutdown ───────────────────────────────────────────────────────

const FORCE_SHUTDOWN_MS = 10_000;
let shuttingDown = false;

function shutdown(signal, exitCode = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info("Shutting down", { signal });
  clearInterval(cleanupTimer);
  if (reminderTimer) clearInterval(reminderTimer);

  const forceExit = setTimeout(() => {
    logger.warn("Forced shutdown after timeout", { timeoutMs: FORCE_SHUTDOWN_MS });
    server.closeAllConnections?.();
    process.exit(1);
  }, FORCE_SHUTDOWN_MS);
  forceExit.unref();

  server.close(async (err) => {
    clearTimeout(forceExit);
    try { await app.locals.metricsService.stop(); }
    catch (e) { logger.error("Error flushing request metrics", { message: e.message }); }
    try { await db.$disconnect(); }
    catch (e) { logger.error("Error disconnecting database", { message: e.message }); }

    if (err) {
      logger.error("Server closed with error", { message: err.message });
      process.exit(1);
    }
    process.exit(exitCode);
  });
}

process.once("SIGINT",  () => shutdown("SIGINT"));
process.once("SIGTERM", () => shutdown("SIGTERM"));

process.on("unhandledRejection", (reason) => {
  logger.fatal("Unhandled promise rejection", {
    message: reason instanceof Error ? reason.message : String(reason),
    stack: reason instanceof Error ? reason.stack : undefined,
  });
  shutdown("unhandledRejection", 1);
});

process.on("uncaughtException", (err) => {
  logger.fatal("Uncaught exception", { message: err.message, stack: err.stack });
  shutdown("uncaughtException", 1);
});

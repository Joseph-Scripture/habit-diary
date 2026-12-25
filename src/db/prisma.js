import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@prisma/client";

let _client = null;

// Remote/serverless PostgreSQL (e.g. Neon) can take a couple of seconds to open
// the first TLS connection. Prisma's defaults (2s to acquire a transaction,
// 5s total) are too tight for that cold start, so widen both the pool's
// connect timeout and Prisma's transaction defaults.
export const DB_POOL_OPTIONS = {
  connectionTimeoutMillis: 10_000,
  idleTimeoutMillis: 60_000,
  keepAlive: true,
};

export const DB_TRANSACTION_OPTIONS = {
  maxWait: 10_000,
  timeout: 15_000,
};

/**
 * Return a singleton PrismaClient using the pg driver adapter.
 * Runtime callers should pass the restricted non-owner role connection
 * (DATABASE_URL_POOLED) so PostgreSQL row-level security is enforced; the
 * privileged owner connection is reserved for migrations.
 */
export function getDatabaseClient(connectionString) {
  if (!_client) {
    const adapter = new PrismaPg({ ...DB_POOL_OPTIONS, connectionString });
    _client = new PrismaClient({ adapter, transactionOptions: DB_TRANSACTION_OPTIONS });
  }
  return _client;
}

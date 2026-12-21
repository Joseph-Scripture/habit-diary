import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@prisma/client";

let _client = null;

/**
 * Return a singleton PrismaClient using the pg driver adapter.
 */
export function getDatabaseClient(connectionString) {
  if (!_client) {
    const adapter = new PrismaPg({ connectionString });
    _client = new PrismaClient({ adapter });
  }
  return _client;
}

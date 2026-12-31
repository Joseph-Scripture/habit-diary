import { logger as defaultLogger } from "../config/logger.js";
import { maskNetwork } from "../lib/ip-network.js";

const BUCKET_MS = 10_000;
const FLUSH_INTERVAL_MS = 5_000;
const MAX_BUFFER_KEYS = 20_000;
const OVERFLOW_NETWORK = "other";

/**
 * Aggregate API traffic in memory into 10-second UTC buckets per masked
 * network, then flush atomically to PostgreSQL. Counts from multiple backend
 * instances add up naturally. The buffer is capped so a flood of distinct
 * addresses cannot grow memory without bound; excess keys share "other".
 */
export class RequestMetricsService {
  constructor(repository, {
    flushIntervalMs = FLUSH_INTERVAL_MS,
    bucketMs = BUCKET_MS,
    now = () => Date.now(),
    maxBufferKeys = MAX_BUFFER_KEYS,
    logger = defaultLogger,
  } = {}) {
    this.repository = repository;
    this.flushIntervalMs = flushIntervalMs;
    this.bucketMs = bucketMs;
    this.now = now;
    this.maxBufferKeys = maxBufferKeys;
    this.logger = logger;
    this.buffer = new Map();
    this.timer = null;
  }

  get pendingKeys() {
    return this.buffer.size;
  }

  record(ip, at = this.now()) {
    const timestamp = at instanceof Date ? at.getTime() : Number(at);
    if (!Number.isFinite(timestamp)) return;

    const bucketStart = Math.floor(timestamp / this.bucketMs) * this.bucketMs;
    let network = maskNetwork(ip);
    let key = `${bucketStart}|${network}`;
    if (!this.buffer.has(key) && this.buffer.size >= this.maxBufferKeys) {
      network = OVERFLOW_NETWORK;
      key = `${bucketStart}|${network}`;
    }

    const current = this.buffer.get(key);
    if (current) current.requests += 1;
    else this.buffer.set(key, { bucketStart, network, requests: 1 });
  }

  async flush() {
    if (this.buffer.size === 0) return 0;
    const batch = this.buffer;
    this.buffer = new Map();
    const rows = [...batch.values()].map((entry) => ({
      bucketStart: new Date(entry.bucketStart).toISOString(),
      network: entry.network,
      requests: entry.requests,
    }));

    try {
      return await this.repository.record(rows);
    } catch (err) {
      // Keep failed counts; merge with anything recorded while the write ran.
      for (const [key, entry] of batch) {
        const current = this.buffer.get(key);
        if (current) current.requests += entry.requests;
        else this.buffer.set(key, entry);
      }
      throw err;
    }
  }

  start() {
    if (this.timer) return;
    this.timer = setInterval(() => {
      this.flush().catch((err) => {
        this.logger.warn("Failed to flush request metrics", {
          pendingKeys: this.buffer.size,
          message: err?.message || String(err),
        });
      });
    }, this.flushIntervalMs);
    this.timer.unref?.();
  }

  async stop() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    try {
      await this.flush();
    } catch (err) {
      this.logger.warn("Failed to flush request metrics during shutdown", {
        pendingKeys: this.buffer.size,
        message: err?.message || String(err),
      });
    }
  }
}

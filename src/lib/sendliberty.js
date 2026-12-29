import { logger } from "../config/logger.js";

export const SENDLIBERTY_API_URL = "https://sendliberty.com/api/send";
const DEFAULT_TIMEOUT_MS = 15_000;

export class SendlibertyError extends Error {
  constructor(message, { status = 0, code = "sendliberty_error", retryAfter = null } = {}) {
    super(message);
    this.name = "SendlibertyError";
    this.status = status;
    this.code = code;
    this.retryAfter = retryAfter;
  }
}

function isConfigured(env) {
  return Boolean(env?.SL_API_KEY && env?.SL_FROM);
}

export function hasSendlibertyConfig(env) {
  return isConfigured(env);
}

function parseRetryAfter(value) {
  if (value === null || value === undefined || value === "") return null;
  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds >= 0) return seconds;
  const timestamp = Date.parse(String(value));
  if (!Number.isNaN(timestamp)) {
    return Math.max(0, Math.ceil((timestamp - Date.now()) / 1000));
  }
  return null;
}

function readHeader(headers, name) {
  if (!headers) return null;
  if (typeof headers.get === "function") return headers.get(name);
  const key = Object.keys(headers).find((candidate) => candidate.toLowerCase() === name.toLowerCase());
  return key ? headers[key] : null;
}

function extractErrorMessage(data, fallback) {
  if (typeof data === "string" && data.trim()) return data.trim().slice(0, 300);
  if (data && typeof data === "object") {
    const candidates = [
      data.message,
      data.error?.message,
      typeof data.error === "string" ? data.error : null,
      data.detail,
    ];
    const found = candidates.find((value) => typeof value === "string" && value.trim());
    if (found) return found.trim().slice(0, 300);
  }
  return fallback;
}

function buildPayload({ from, to, subject, html, text, replyTo, cc, bcc, attachments }) {
  const payload = { from, to, subject, html, text };
  if (replyTo) payload.replyTo = replyTo;
  if (cc) payload.cc = cc;
  if (bcc) payload.bcc = bcc;
  if (attachments) payload.attachments = attachments;
  return payload;
}

/**
 * Send a transactional email through Sendliberty. Server-side only: SL_API_KEY
 * must never be referenced from browser code. Requires environment variables
 * SL_API_KEY and SL_FROM (e.g. "Habit Diary <you@gmail.com>").
 */
export async function sendEmailViaSendliberty({
  env,
  to,
  subject,
  html,
  text,
  replyTo,
  cc,
  bcc,
  attachments,
  fetchImpl = fetch,
  timeoutMs = DEFAULT_TIMEOUT_MS,
}) {
  if (!isConfigured(env)) {
    throw new SendlibertyError(
      "SL_API_KEY and SL_FROM are required to send email via Sendliberty.",
      { code: "sendliberty_config" },
    );
  }
  if (!to || (Array.isArray(to) && to.length === 0)) {
    throw new SendlibertyError("A recipient is required.", { code: "sendliberty_config" });
  }
  if (!subject || typeof subject !== "string") {
    throw new SendlibertyError("An email subject is required.", { code: "sendliberty_config" });
  }
  if (typeof html !== "string" || !html.trim() || typeof text !== "string" || !text.trim()) {
    throw new SendlibertyError("Both html and text email bodies are required.", {
      code: "sendliberty_config",
    });
  }

  const payload = buildPayload({
    from: env.SL_FROM,
    to,
    subject,
    html,
    text,
    replyTo,
    cc,
    bcc,
    attachments,
  });

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  timer.unref?.();

  try {
    const response = await fetchImpl(SENDLIBERTY_API_URL, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${env.SL_API_KEY}`,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });

    const rawBody = typeof response.text === "function" ? await response.text() : "";
    let data = null;
    if (rawBody) {
      try {
        data = JSON.parse(rawBody);
      } catch {
        data = rawBody;
      }
    }

    if (!response.ok) {
      const fallback = response.statusText || "Sendliberty request failed";
      const message = extractErrorMessage(data, fallback);
      const retryAfter = parseRetryAfter(readHeader(response.headers, "retry-after"));
      logger.warn("Sendliberty email failed", {
        status: response.status,
        detail: message,
        ...(retryAfter !== null ? { retryAfter } : {}),
      });
      throw new SendlibertyError(
        `Sendliberty email failed (${response.status}): ${message}`,
        { status: response.status, code: "sendliberty_request_failed", retryAfter },
      );
    }

    if (data && typeof data === "object" && data.success === false) {
      const message = extractErrorMessage(data, "Sendliberty rejected the email");
      logger.warn("Sendliberty email rejected", { status: response.status, detail: message });
      throw new SendlibertyError(`Sendliberty email rejected: ${message}`, {
        status: response.status,
        code: "sendliberty_request_failed",
      });
    }

    return {
      provider: "sendliberty",
      success: true,
      messageId: data && typeof data === "object" ? data.messageId ?? null : null,
      debug: data && typeof data === "object" ? data.debug ?? null : null,
    };
  } catch (err) {
    if (err instanceof SendlibertyError) throw err;
    if (err?.name === "AbortError") {
      logger.error("Sendliberty request timed out", { timeoutMs });
      throw new SendlibertyError(`Sendliberty request timed out after ${timeoutMs}ms.`, {
        code: "sendliberty_timeout",
      });
    }
    logger.error("Sendliberty request failed", { detail: err?.message || String(err) });
    throw new SendlibertyError(`Sendliberty request failed: ${err?.message || "network error"}`, {
      code: "sendliberty_network_error",
    });
  } finally {
    clearTimeout(timer);
  }
}

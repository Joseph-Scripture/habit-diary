// Internal AI provider adapter (spec §7.2). Server-side only; any
// OpenAI-compatible chat-completions endpoint works (Groq, Ollama, ...).
// The adapter knows nothing about domain data: callers pass the system prompt,
// the delimited user content and the JSON schema for structured output.
//
// Safety properties:
// - requests never carry direct identifiers or journal text unless the caller
//   explicitly put them in the user content;
// - 30 s default timeout covers the whole retry sequence;
// - at most one retry for 429/5xx/network with jittered backoff;
// - only status codes and error codes are surfaced; prompt/response text and
//   provider response IDs are never stored or logged.

const RETRYABLE_STATUS = new Set([429, 500, 502, 503, 504]);

export class AiProviderError extends Error {
  constructor(code, message, { retryable = false, status } = {}) {
    super(message);
    this.name = "AiProviderError";
    this.code = code;
    this.retryable = retryable;
    this.status = status;
  }
}

function tokenCount(value) {
  return Number.isInteger(value) && value >= 0 ? value : null;
}

function readUsage(body, fallbackModel) {
  const usage = body?.usage && typeof body.usage === "object" ? body.usage : {};
  return {
    model: typeof body?.model === "string" && body.model.trim() ? body.model.trim().slice(0, 200) : fallbackModel,
    inputTokens: tokenCount(usage.prompt_tokens ?? usage.input_tokens),
    outputTokens: tokenCount(usage.completion_tokens ?? usage.output_tokens),
  };
}

export function createAiProvider({
  baseUrl,
  apiKey = null,
  model,
  timeoutMs = 30_000,
  maxOutputTokens = 1024,
  maxRetries = 1,
  retryBaseDelayMs = 500,
  fetchImpl = globalThis.fetch,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  random = Math.random,
} = {}) {
  const endpoint = `${String(baseUrl).replace(/\/+$/, "")}/chat/completions`;

  async function requestOnce({ schema, system, user, maxTokens }, attemptTimeoutMs) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), attemptTimeoutMs);
    let response;
    let body;
    try {
      response = await fetchImpl(endpoint, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json",
          ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}),
        },
        body: JSON.stringify({
          model,
          temperature: 0.2,
          max_tokens: maxTokens,
          messages: [
            { role: "system", content: system },
            { role: "user", content: user },
          ],
          response_format: {
            type: "json_schema",
            json_schema: { name: "suggestions", strict: true, schema },
          },
        }),
        signal: controller.signal,
      });
      body = await response.json().catch(() => null);
    } catch (err) {
      if (controller.signal.aborted || err?.name === "AbortError" || err?.name === "TimeoutError") {
        throw new AiProviderError("timeout", "The AI provider did not respond in time.");
      }
      throw new AiProviderError("network", "The AI provider could not be reached.", { retryable: true });
    } finally {
      clearTimeout(timer);
    }

    if (!response.ok) {
      const retryable = RETRYABLE_STATUS.has(response.status);
      throw new AiProviderError(
        "http_error",
        `The AI provider returned HTTP ${response.status}.`,
        { retryable, status: response.status },
      );
    }

    const content = body?.choices?.[0]?.message?.content;
    if (typeof content !== "string" || content.trim() === "") {
      throw new AiProviderError("bad_response", "The AI provider returned an empty response.");
    }

    return { text: content, usage: readUsage(body, model) };
  }

  async function suggest({ kind, schema, system, user, maxTokens = maxOutputTokens } = {}) {
    const deadline = Date.now() + timeoutMs;
    let lastError;
    let attempt = 0;

    while (attempt <= maxRetries) {
      const remaining = deadline - Date.now();
      if (remaining <= 0) break;

      try {
        return await requestOnce({ kind, schema, system, user, maxTokens }, remaining);
      } catch (err) {
        lastError = err instanceof AiProviderError
          ? err
          : new AiProviderError("network", "The AI provider request failed.", { retryable: true });

        if (!lastError.retryable || attempt === maxRetries) break;

        // Jittered backoff, but never sleep past the overall deadline.
        const delay = Math.min(retryBaseDelayMs * (0.5 + random() * 0.5), Math.max(0, deadline - Date.now() - 1));
        if (delay > 0) await sleep(delay);
        attempt += 1;
      }
    }

    throw lastError || new AiProviderError("timeout", "The AI provider did not respond in time.");
  }

  return { suggest };
}

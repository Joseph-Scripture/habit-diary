import test from "node:test";
import assert from "node:assert/strict";
import { createAiProvider, AiProviderError } from "../src/lib/ai/provider.js";

const SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["habits"],
  properties: { habits: { type: "array", items: { type: "object" } } },
};

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function okBody(content = '{"habits":[]}', { model = "resp-model", usage = { prompt_tokens: 11, completion_tokens: 7 } } = {}) {
  return { model, choices: [{ message: { content } }], usage };
}

function makeProvider(fetchImpl, overrides = {}) {
  const sleeps = [];
  const provider = createAiProvider({
    baseUrl: "https://api.groq.com/openai/v1/",
    apiKey: "gsk_secret_key",
    model: "openai/gpt-oss-20b",
    fetchImpl,
    sleep: async (ms) => { sleeps.push(ms); },
    random: () => 0.5,
    retryBaseDelayMs: 500,
    ...overrides,
  });
  return { provider, sleeps };
}

test("sends an OpenAI-compatible structured-output request and reads usage", async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init, body: JSON.parse(init.body) });
    return jsonResponse(okBody('{"habits":[]}'));
  };
  const { provider } = makeProvider(fetchImpl);

  const result = await provider.suggest({
    kind: "plan_goal",
    schema: SCHEMA,
    system: "system rules",
    user: "<user_context>{}</user_context>",
    maxTokens: 321,
  });

  assert.equal(calls.length, 1);
  const { url, init, body } = calls[0];
  assert.equal(url, "https://api.groq.com/openai/v1/chat/completions");
  assert.equal(init.method, "POST");
  assert.equal(init.headers.authorization, "Bearer gsk_secret_key");
  assert.match(init.headers["content-type"], /application\/json/);
  assert.equal(body.model, "openai/gpt-oss-20b");
  assert.equal(body.temperature, 0.2);
  assert.equal(body.max_tokens, 321);
  assert.deepEqual(body.messages, [
    { role: "system", content: "system rules" },
    { role: "user", content: "<user_context>{}</user_context>" },
  ]);
  assert.deepEqual(body.response_format, {
    type: "json_schema",
    json_schema: { name: "suggestions", strict: true, schema: SCHEMA },
  });
  assert.ok(init.signal instanceof AbortSignal);

  assert.equal(result.text, '{"habits":[]}');
  assert.deepEqual(result.usage, { model: "resp-model", inputTokens: 11, outputTokens: 7 });
});

test("accepts input_tokens/output_tokens aliases, missing usage and a configured model fallback", async () => {
  const alias = makeProvider(async () => jsonResponse({
    model: "groq-model",
    choices: [{ message: { content: "{}" } }],
    usage: { input_tokens: 3, output_tokens: 4 },
  }));
  const first = await alias.provider.suggest({ system: "s", user: "u", schema: SCHEMA });
  assert.deepEqual(first.usage, { model: "groq-model", inputTokens: 3, outputTokens: 4 });

  const noUsage = makeProvider(async () => jsonResponse({
    choices: [{ message: { content: "{}" } }],
  }));
  const second = await noUsage.provider.suggest({ system: "s", user: "u", schema: SCHEMA });
  assert.deepEqual(second.usage, { model: "openai/gpt-oss-20b", inputTokens: null, outputTokens: null });
});

test("retries once on 5xx with jittered backoff, then succeeds", async () => {
  let attempt = 0;
  const fetchImpl = async () => {
    attempt += 1;
    if (attempt === 1) return jsonResponse({ error: "upstream" }, 503);
    return jsonResponse(okBody());
  };
  const { provider, sleeps } = makeProvider(fetchImpl);
  const result = await provider.suggest({ system: "s", user: "u", schema: SCHEMA });

  assert.equal(result.text, '{"habits":[]}');
  assert.equal(attempt, 2);
  assert.deepEqual(sleeps, [375]); // 500ms * (0.5 + 0.5 * 0.5)
});

test("retries once on 429 and network errors, then stops after the single retry", async () => {
  let attempt = 0;
  const retryAfter429 = makeProvider(async () => {
    attempt += 1;
    return attempt === 1 ? jsonResponse({ error: "slow down" }, 429) : jsonResponse(okBody());
  });
  assert.equal((await retryAfter429.provider.suggest({ system: "s", user: "u", schema: SCHEMA })).text, '{"habits":[]}');
  assert.equal(attempt, 2);

  let networkAttempts = 0;
  const networkThenOk = makeProvider(async () => {
    networkAttempts += 1;
    if (networkAttempts === 1) throw new TypeError("fetch failed");
    return jsonResponse(okBody());
  });
  assert.equal((await networkThenOk.provider.suggest({ system: "s", user: "u", schema: SCHEMA })).text, '{"habits":[]}');
  assert.equal(networkAttempts, 2);

  let failures = 0;
  const alwaysFails = makeProvider(async () => {
    failures += 1;
    return jsonResponse({ error: "down" }, 500);
  });
  await assert.rejects(
    alwaysFails.provider.suggest({ system: "s", user: "u", schema: SCHEMA }),
    (err) => {
      assert.ok(err instanceof AiProviderError);
      assert.equal(err.code, "http_error");
      assert.equal(err.status, 500);
      assert.equal(err.retryable, true);
      assert.equal(err.message, "The AI provider returned HTTP 500.");
      assert.doesNotMatch(err.message, /gsk_secret_key|system rules/);
      return true;
    },
  );
  assert.equal(failures, 2);
  assert.equal(alwaysFails.sleeps.length, 1);
});

test("does not retry non-retryable client errors", async () => {
  let calls = 0;
  const { provider, sleeps } = makeProvider(async () => {
    calls += 1;
    return jsonResponse({ error: "bad request" }, 400);
  });
  await assert.rejects(
    provider.suggest({ system: "s", user: "u", schema: SCHEMA }),
    (err) => err instanceof AiProviderError && err.code === "http_error" && err.status === 400 && err.retryable === false,
  );
  assert.equal(calls, 1);
  assert.deepEqual(sleeps, []);
});

test("times out within the configured budget and reports a timeout error", async () => {
  let calls = 0;
  const fetchImpl = (_url, init) => new Promise((_resolve, reject) => {
    calls += 1;
    init.signal.addEventListener("abort", () => {
      const err = new Error("The operation was aborted");
      err.name = "AbortError";
      reject(err);
    });
  });
  const { provider, sleeps } = makeProvider(fetchImpl, { timeoutMs: 25, maxRetries: 1 });

  const started = Date.now();
  await assert.rejects(
    provider.suggest({ system: "s", user: "u", schema: SCHEMA }),
    (err) => err instanceof AiProviderError && err.code === "timeout",
  );
  const elapsed = Date.now() - started;

  assert.equal(calls, 1);
  assert.deepEqual(sleeps, []);
  assert.ok(elapsed >= 20 && elapsed < 1000, `elapsed ${elapsed}ms`);
});

test("empty or non-JSON responses are rejected as bad_response", async () => {
  for (const response of [
    jsonResponse({ choices: [] }),
    jsonResponse({ choices: [{ message: { content: "   " } }] }),
    new Response("not json", { status: 200 }),
  ]) {
    const { provider } = makeProvider(async () => response);
    await assert.rejects(
      provider.suggest({ system: "s", user: "u", schema: SCHEMA }),
      (err) => err instanceof AiProviderError && err.code === "bad_response",
    );
  }
});

test("error responses are mapped before reading content and never leak the key", async () => {
  const { provider } = makeProvider(async () => new Response("<html>oops</html>", { status: 502 }));
  await assert.rejects(
    provider.suggest({ system: "s", user: "u", schema: SCHEMA }),
    (err) => {
      assert.equal(err.code, "http_error");
      assert.equal(err.status, 502);
      assert.equal(err.retryable, true);
      assert.doesNotMatch(err.message, /gsk_secret_key/);
      return true;
    },
  );
});

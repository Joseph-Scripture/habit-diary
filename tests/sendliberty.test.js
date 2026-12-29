import test from "node:test";
import assert from "node:assert/strict";
import {
  SENDLIBERTY_API_URL,
  SendlibertyError,
  sendEmailViaSendliberty,
} from "../src/lib/sendliberty.js";
import { buildPasswordResetEmail, sendEmail, sendPasswordResetEmail } from "../src/lib/mailer.js";

function response({ ok = true, status = 200, statusText = "OK", body = "", headers = {} } = {}) {
  const headerMap = new Headers(headers);
  return {
    ok,
    status,
    statusText,
    headers: headerMap,
    async text() {
      return typeof body === "string" ? body : JSON.stringify(body);
    },
  };
}

const baseEnv = {
  SL_API_KEY: "sl_test_key_123",
  SL_FROM: "Habit Diary <sender@gmail.com>",
  APP_URL: "http://localhost:5173",
  PASSWORD_RESET_TTL_SECONDS: 3600,
};

test("Sendliberty helper posts JSON with bearer auth and both bodies", async () => {
  let captured;
  const fakeFetch = async (url, options) => {
    captured = { url, options };
    return response({
      body: { success: true, messageId: "msg-123", debug: { health: "good", warnings: 0, issues: [] } },
    });
  };

  const result = await sendEmailViaSendliberty({
    env: baseEnv,
    to: "user@example.com",
    subject: "Welcome",
    html: "<p>Hello <strong>there</strong></p>",
    text: "Hello there",
    replyTo: "support@example.com",
    fetchImpl: fakeFetch,
  });

  assert.equal(captured.url, SENDLIBERTY_API_URL);
  assert.equal(captured.url, "https://sendliberty.com/api/send");
  assert.equal(captured.options.method, "POST");
  assert.equal(captured.options.headers.Authorization, "Bearer sl_test_key_123");
  assert.equal(captured.options.headers["Content-Type"], "application/json");
  assert.ok(captured.options.signal instanceof AbortSignal);
  assert.deepEqual(JSON.parse(captured.options.body), {
    from: "Habit Diary <sender@gmail.com>",
    to: "user@example.com",
    subject: "Welcome",
    html: "<p>Hello <strong>there</strong></p>",
    text: "Hello there",
    replyTo: "support@example.com",
  });
  assert.deepEqual(result, {
    provider: "sendliberty",
    success: true,
    messageId: "msg-123",
    debug: { health: "good", warnings: 0, issues: [] },
  });
});

test("password reset email uses Sendliberty with html and plain-text link", async () => {
  let captured;
  const fakeFetch = async (url, options) => {
    captured = { url, options };
    return response({ body: { success: true, messageId: "reset-1" } });
  };

  const result = await sendPasswordResetEmail({
    env: baseEnv,
    to: "alice@example.com",
    token: "abc123+token",
    fetchImpl: fakeFetch,
  });

  assert.equal(result.messageId, "reset-1");
  assert.equal(captured.url, SENDLIBERTY_API_URL);
  const payload = JSON.parse(captured.options.body);
  assert.equal(payload.from, baseEnv.SL_FROM);
  assert.equal(payload.to, "alice@example.com");
  assert.equal(payload.subject, "Reset your Habit Diary password");
  const expectedLink = "http://localhost:5173/reset-password?token=abc123%2Btoken";
  assert.ok(payload.text.includes(expectedLink));
  assert.ok(payload.html.includes(`href="${expectedLink}"`));
  assert.ok(payload.text.includes("1 hour"));
  assert.ok(payload.html.includes("1 hour"));
});

test("Sendliberty helper surfaces non-2xx status and API error message cleanly", async () => {
  const fakeFetch = async () =>
    response({
      ok: false,
      status: 422,
      statusText: "Unprocessable Entity",
      body: { success: false, message: "Recipient is on the suppression list" },
    });

  await assert.rejects(
    () =>
      sendEmailViaSendliberty({
        env: baseEnv,
        to: "bounced@example.com",
        subject: "Hello",
        html: "<p>Hello</p>",
        text: "Hello",
        fetchImpl: fakeFetch,
      }),
    (err) => {
      assert.ok(err instanceof SendlibertyError);
      assert.equal(err.status, 422);
      assert.equal(err.code, "sendliberty_request_failed");
      assert.match(err.message, /422/);
      assert.match(err.message, /suppression list/);
      assert.equal(err.message.includes(baseEnv.SL_API_KEY), false);
      return true;
    },
  );
});

test("Sendliberty helper parses Retry-After on 429 and falls back to raw error text", async () => {
  await assert.rejects(
    () =>
      sendEmailViaSendliberty({
        env: baseEnv,
        to: "a@example.com",
        subject: "Hi",
        html: "<p>Hi</p>",
        text: "Hi",
        fetchImpl: async () =>
          response({
            ok: false,
            status: 429,
            statusText: "Too Many Requests",
            headers: { "retry-after": "30" },
            body: { success: false, message: "Rate limited" },
          }),
      }),
    (err) => {
      assert.equal(err.status, 429);
      assert.equal(err.retryAfter, 30);
      assert.match(err.message, /Rate limited/);
      return true;
    },
  );

  await assert.rejects(
    () =>
      sendEmailViaSendliberty({
        env: baseEnv,
        to: "a@example.com",
        subject: "Hi",
        html: "<p>Hi</p>",
        text: "Hi",
        fetchImpl: async () =>
          response({ ok: false, status: 500, statusText: "Internal Server Error", body: "upstream exploded" }),
      }),
    (err) => err.status === 500 && /upstream exploded/.test(err.message),
  );
});

test("Sendliberty helper handles success:false, missing config/bodies and timeouts", async () => {
  await assert.rejects(
    () =>
      sendEmailViaSendliberty({
        env: baseEnv,
        to: "a@example.com",
        subject: "Hi",
        html: "<p>Hi</p>",
        text: "Hi",
        fetchImpl: async () => response({ body: { success: false, message: "Rejected" } }),
      }),
    (err) => err.code === "sendliberty_request_failed" && /Rejected/.test(err.message),
  );

  await assert.rejects(
    () =>
      sendEmailViaSendliberty({
        env: {},
        to: "a@example.com",
        subject: "Hi",
        html: "<p>Hi</p>",
        text: "Hi",
        fetchImpl: async () => response(),
      }),
    (err) => err.code === "sendliberty_config",
  );

  await assert.rejects(
    () =>
      sendEmailViaSendliberty({
        env: baseEnv,
        to: "a@example.com",
        subject: "Hi",
        html: "<p>Hi</p>",
        text: "",
        fetchImpl: async () => response(),
      }),
    (err) => err.code === "sendliberty_config" && /Both html and text/.test(err.message),
  );

  await assert.rejects(
    () =>
      sendEmailViaSendliberty({
        env: baseEnv,
        to: "a@example.com",
        subject: "Hi",
        html: "<p>Hi</p>",
        text: "Hi",
        timeoutMs: 5,
        fetchImpl: (_url, options) =>
          new Promise((_resolve, reject) => {
            options.signal.addEventListener("abort", () => {
              const err = new Error("aborted");
              err.name = "AbortError";
              reject(err);
            });
          }),
      }),
    (err) => err.code === "sendliberty_timeout" && /timed out/.test(err.message),
  );
});

test("mailer selects Sendliberty first and rejects partial Sendliberty config", async () => {
  let calledUrl;
  const result = await sendEmail({
    env: { ...baseEnv, SMTP_HOST: "smtp.example.com", SMTP_PORT: 587 },
    to: "a@example.com",
    subject: "Hi",
    html: "<p>Hi</p>",
    text: "Hi",
    fetchImpl: async (url) => {
      calledUrl = url;
      return response({ body: { success: true, messageId: "sl-1" } });
    },
  });
  assert.equal(calledUrl, SENDLIBERTY_API_URL);
  assert.equal(result.provider, "sendliberty");

  await assert.rejects(
    () =>
      sendEmail({
        env: { ...baseEnv, SL_FROM: null },
        to: "a@example.com",
        subject: "Hi",
        html: "<p>Hi</p>",
        text: "Hi",
        fetchImpl: async () => response(),
      }),
    /SL_API_KEY and SL_FROM must both be set/,
  );
});

test("buildPasswordResetEmail escapes html and formats the TTL", () => {
  const email = buildPasswordResetEmail(
    { APP_URL: "https://app.example.com", PASSWORD_RESET_TTL_SECONDS: 7200 },
    "a&b",
  );
  assert.equal(email.subject, "Reset your Habit Diary password");
  assert.ok(email.text.includes("2 hours"));
  assert.ok(email.text.includes("https://app.example.com/reset-password?token=a%26b"));
  assert.ok(email.html.includes("href=\"https://app.example.com/reset-password?token=a%26b\""));
  assert.equal(email.html.includes("a&b"), false);
});

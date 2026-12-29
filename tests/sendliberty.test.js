import test from "node:test";
import assert from "node:assert/strict";
import {
  SENDLIBERTY_API_URL,
  SendlibertyError,
  sendEmailViaSendliberty,
} from "../src/lib/sendliberty.js";
import {
  buildDailyReminderEmail,
  buildLoginNotificationEmail,
  buildPasswordResetEmail,
  buildWeeklyReviewEmail,
  buildWelcomeEmail,
  sendDailyReminderEmail,
  sendEmail,
  sendLoginNotificationEmail,
  sendPasswordResetEmail,
  sendWeeklyReviewEmail,
  sendWelcomeEmail,
} from "../src/lib/mailer.js";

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
  // Styled responsive HTML with a button plus the visible fallback link.
  assert.match(payload.html, /<meta name="viewport" content="width=device-width, initial-scale=1">/);
  assert.match(payload.html, /max-width:600px/);
  assert.match(payload.html, /font-family:-apple-system/);
  assert.ok(payload.html.includes(">Reset password</a>"));
  assert.ok(payload.html.includes("If the button doesn&#39;t work") || payload.html.includes("If the button doesn't work"));
  assert.ok(payload.html.split(`href="${expectedLink}"`).length - 1 >= 2);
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
    { APP_URL: "https://app.example.com/", PASSWORD_RESET_TTL_SECONDS: 7200 },
    "a&b",
    { name: "<Alice>" },
  );
  assert.equal(email.subject, "Reset your Habit Diary password");
  assert.ok(email.text.includes("2 hours"));
  assert.ok(email.text.includes("Hi <Alice>,"));
  assert.ok(email.text.includes("https://app.example.com/reset-password?token=a%26b"));
  assert.ok(email.html.includes("href=\"https://app.example.com/reset-password?token=a%26b\""));
  assert.ok(email.html.includes("Hi &lt;Alice&gt;,"));
  assert.equal(email.html.includes("<Alice>"), false);
  assert.equal(email.html.includes("a&b"), false);
});

test("welcome email has a clear responsive body and plain-text fallback", () => {
  const email = buildWelcomeEmail(
    { APP_URL: "https://app.example.com/" },
    { name: "Alice & Bob" },
  );
  assert.equal(email.subject, "Welcome to Habit Diary");
  assert.match(email.html, /<meta name="viewport"/);
  assert.match(email.html, /max-width:600px/);
  assert.ok(email.html.includes("Welcome to Habit Diary, Alice &amp; Bob!"));
  assert.ok(email.html.includes(">Open Habit Diary</a>"));
  assert.ok(email.html.includes("https://app.example.com"));
  assert.ok(email.text.includes("Hi Alice & Bob,"));
  assert.ok(email.text.includes("Your Habit Diary account is ready."));
  assert.ok(email.text.includes("https://app.example.com"));
  assert.equal(email.html.includes("<Alice>"), false);
});

test("login notification email includes time, escaped device and reset link", () => {
  const time = new Date("2026-12-29T17:30:00.000Z");
  const email = buildLoginNotificationEmail(
    { APP_URL: "https://app.example.com" },
    { name: "Alice", userAgent: "Device <script>alert(1)</script>", time },
  );
  assert.equal(email.subject, "New sign-in to your Habit Diary account");
  assert.match(email.html, /<meta name="viewport"/);
  assert.ok(email.html.includes("2026-12-29 17:30 UTC"));
  assert.ok(email.html.includes("Device &lt;script&gt;alert(1)&lt;/script&gt;"));
  assert.equal(email.html.includes("<script>"), false);
  assert.ok(email.html.includes('href="https://app.example.com/forgot-password"'));
  assert.ok(email.html.includes(">Reset your password</a>"));
  assert.ok(email.text.includes("When: 2026-12-29 17:30 UTC"));
  assert.ok(email.text.includes("Device: Device <script>alert(1)</script>"));
  assert.ok(email.text.includes("https://app.example.com/forgot-password"));
});

test("welcome and login notification wrappers send through Sendliberty", async () => {
  const sent = [];
  const fakeFetch = async (url, options) => {
    sent.push(JSON.parse(options.body));
    return response({ body: { success: true, messageId: "ok" } });
  };
  await sendWelcomeEmail({
    env: baseEnv,
    to: "alice@example.com",
    name: "Alice",
    fetchImpl: fakeFetch,
  });
  await sendLoginNotificationEmail({
    env: baseEnv,
    to: "alice@example.com",
    name: "Alice",
    userAgent: "TestBrowser/1.0",
    time: new Date("2026-12-29T17:30:00.000Z"),
    fetchImpl: fakeFetch,
  });
  assert.equal(sent.length, 2);
  assert.equal(sent[0].subject, "Welcome to Habit Diary");
  assert.equal(sent[0].to, "alice@example.com");
  assert.ok(sent[0].html.includes("Open Habit Diary"));
  assert.ok(sent[0].text.includes("Your Habit Diary account is ready."));
  assert.equal(sent[1].subject, "New sign-in to your Habit Diary account");
  assert.ok(sent[1].html.includes("TestBrowser/1.0"));
  assert.ok(sent[1].text.includes("2026-12-29 17:30 UTC"));
});

test("daily and weekly reminder emails are localized, escaped and include app links", () => {
  const daily = buildDailyReminderEmail(
    { APP_URL: "https://app.example.com/" },
    { name: "Alice & Bob", pending: 1, locale: "en" },
  );
  assert.equal(daily.subject, "1 habit is waiting today");
  assert.ok(daily.text.includes("Hi Alice & Bob,"));
  assert.ok(daily.text.includes("You have 1 habit to check in today."));
  assert.ok(daily.text.includes("https://app.example.com"));
  assert.ok(daily.text.includes("https://app.example.com/settings"));
  assert.ok(daily.html.includes("Hi Alice &amp; Bob,"));
  assert.ok(daily.html.includes(">Open Habit Diary</a>"));
  assert.ok(daily.html.includes("https://app.example.com/settings"));
  assert.match(daily.html, /max-width:600px/);

  const frenchDaily = buildDailyReminderEmail(
    { APP_URL: "https://app.example.com" },
    { name: "<Alice>", pending: 3, locale: "fr" },
  );
  assert.equal(frenchDaily.subject, "3 habitudes vous attendent aujourd’hui");
  assert.ok(frenchDaily.text.includes("Bonjour <Alice>,"));
  assert.ok(frenchDaily.text.includes("Vous avez 3 habitudes à valider aujourd’hui."));
  assert.ok(frenchDaily.html.includes("Bonjour &lt;Alice&gt;,"));
  assert.equal(frenchDaily.html.includes("<Alice>"), false);

  const weekly = buildWeeklyReviewEmail(
    { APP_URL: "https://app.example.com" },
    { name: "Alice", locale: "en" },
  );
  assert.equal(weekly.subject, "Your weekly Habit Diary review");
  assert.ok(weekly.text.includes("https://app.example.com/journal"));
  assert.ok(weekly.html.includes(">Write in your journal</a>"));
  assert.ok(weekly.html.includes("https://app.example.com/settings"));

  const frenchWeekly = buildWeeklyReviewEmail(
    { APP_URL: "https://app.example.com" },
    { name: "Alice", locale: "fr" },
  );
  assert.equal(frenchWeekly.subject, "Votre revue hebdomadaire Habit Diary");
  assert.ok(frenchWeekly.text.includes("Bonjour Alice,"));
  assert.ok(frenchWeekly.text.includes("Écrire dans mon journal"));
});

test("reminder email wrappers send through Sendliberty with localized subjects", async () => {
  const sent = [];
  const fakeFetch = async (url, options) => {
    sent.push(JSON.parse(options.body));
    return response({ body: { success: true, messageId: "reminder-ok" } });
  };
  await sendDailyReminderEmail({
    env: baseEnv,
    to: "alice@example.com",
    name: "Alice",
    pending: 2,
    locale: "en",
    fetchImpl: fakeFetch,
  });
  await sendWeeklyReviewEmail({
    env: baseEnv,
    to: "alice@example.com",
    name: "Alice",
    locale: "fr",
    fetchImpl: fakeFetch,
  });
  assert.equal(sent.length, 2);
  assert.equal(sent[0].subject, "2 habits are waiting today");
  assert.equal(sent[0].to, "alice@example.com");
  assert.ok(sent[0].text.includes("You have 2 habits to check in today."));
  assert.equal(sent[1].subject, "Votre revue hebdomadaire Habit Diary");
  assert.ok(sent[1].html.includes("Écrire dans mon journal"));
  assert.ok(sent[1].text.includes("http://localhost:5173/journal"));
});

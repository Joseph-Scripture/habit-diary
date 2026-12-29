import test from "node:test";
import assert from "node:assert/strict";
import { AuthService } from "../src/services/auth.service.js";
import { isStrongPassword, passwordErrors } from "../src/lib/password-policy.js";
import { FakeAuthRepo, createFakeMailer, testEnv } from "./helpers/fake-auth-repo.js";

const PASSWORD = "Correct-Horse-9";
const NEW_PASSWORD = "Brand-New-Pass7";

function setup() {
  const repo = new FakeAuthRepo();
  const mailer = createFakeMailer();
  const service = new AuthService(repo, testEnv, mailer);
  return { repo, mailer, service };
}

test("password policy: 8-72 chars with lower, upper, digit and special character", () => {
  assert.equal(isStrongPassword(PASSWORD), true);
  assert.equal(isStrongPassword("Aa1!aaaa"), true);

  assert.deepEqual(passwordErrors("Short1!"), ["Password must be at least 8 characters."]);
  assert.deepEqual(passwordErrors("alllowercase1!"), ["Password must contain an uppercase letter."]);
  assert.deepEqual(passwordErrors("ALLUPPERCASE1!"), ["Password must contain a lowercase letter."]);
  assert.deepEqual(passwordErrors("NoDigitsHere!!"), ["Password must contain a number."]);
  assert.deepEqual(passwordErrors("NoSpecial123"), ["Password must contain a special character."]);
  assert.deepEqual(passwordErrors("Aa1!" + "x".repeat(69)), ["Password must be at most 72 characters."]);
  // Whitespace does not count as the special character.
  assert.deepEqual(passwordErrors("Abcdefg1 "), ["Password must contain a special character."]);
  assert.equal(isStrongPassword(null), false);
});

test("register creates an active account immediately, hashes the password and sends a welcome email", async () => {
  const { repo, mailer, service } = setup();

  const { user } = await service.register({
    email: "  Alice@Example.COM  ",
    password: PASSWORD,
    name: "Alice",
  });

  assert.equal(user.email, "alice@example.com");
  assert.equal(user.name, "Alice");
  assert.equal(user.passwordHash, undefined);

  const stored = await repo.findUserByEmail("alice@example.com");
  assert.ok(stored.passwordHash.startsWith("$2"));
  assert.notEqual(stored.passwordHash, PASSWORD);
  assert.equal("emailVerifiedAt" in stored, false);

  // No verification step: login works right away.
  const session = await service.login({
    email: "ALICE@EXAMPLE.COM",
    password: PASSWORD,
    userAgent: "TestBrowser/1.0",
  });
  assert.equal(session.rawToken.length, 64);
  const authenticated = await service.authenticateSession(session.rawToken);
  assert.equal(authenticated.email, "alice@example.com");
  assert.equal(authenticated.passwordHash, undefined);

  assert.equal(mailer.sent.length, 2);
  const welcome = mailer.sent.find((m) => m.type === "welcome");
  assert.equal(welcome.to, "alice@example.com");
  assert.equal(welcome.name, "Alice");
  assert.equal(welcome.env, testEnv);
  const loginMail = mailer.sent.find((m) => m.type === "login_notification");
  assert.equal(loginMail.to, "alice@example.com");
  assert.equal(loginMail.name, "Alice");
  assert.equal(loginMail.userAgent, "TestBrowser/1.0");
  assert.ok(loginMail.time instanceof Date);
});

test("register rejects weak passwords with 422 fieldErrors and creates nothing", async () => {
  const { repo, mailer, service } = setup();
  const weak = [
    "Short1!",
    "alllowercase1!",
    "ALLUPPERCASE1!",
    "NoDigitsHere!!",
    "NoSpecial123",
    "Aa1!" + "x".repeat(69),
  ];

  for (const [index, password] of weak.entries()) {
    await assert.rejects(
      service.register({ email: `weak${index}@example.com`, password }),
      (err) =>
        err.statusCode === 422 &&
        err.code === "validation_error" &&
        Array.isArray(err.details?.fieldErrors?.password) &&
        err.details.fieldErrors.password.length > 0,
    );
  }
  assert.equal(repo.users.size, 0);
  assert.equal(mailer.sent.length, 0);
});

test("register rejects an existing email (case-insensitive) with 409", async () => {
  const { repo, mailer, service } = setup();

  const first = await service.register({ email: "alice@example.com", password: PASSWORD });
  assert.equal(first.user.email, "alice@example.com");

  for (const email of ["alice@example.com", "  ALICE@Example.com "]) {
    await assert.rejects(
      service.register({ email, password: NEW_PASSWORD }),
      (err) => err.statusCode === 409 && err.code === "email_taken" && err.message === "An account with this email already exists.",
    );
  }
  assert.equal(repo.users.size, 1);
  assert.equal(mailer.sent.length, 1);
  assert.equal(mailer.sent[0].type, "welcome");
});

test("register maps a concurrent unique-constraint violation to 409", async () => {
  const { repo, service } = setup();
  // Simulate the race: pre-check sees no user, insert hits the unique index.
  const find = repo.findUserByEmail.bind(repo);
  let precheck = true;
  repo.findUserByEmail = async (email) => {
    if (precheck) { precheck = false; return null; }
    return find(email);
  };
  await repo.createUser({ email: "deleted@example.com", name: null, passwordHash: "x" });
  await assert.rejects(
    service.register({ email: "deleted@example.com", password: PASSWORD }),
    (err) => err.statusCode === 409 && err.code === "email_taken",
  );
});

test("login rejects unknown users and wrong passwords with the same generic 401", async () => {
  const { service } = setup();
  await service.register({ email: "alice@example.com", password: PASSWORD });

  for (const creds of [
    { email: "nobody@example.com", password: PASSWORD },
    { email: "alice@example.com", password: "Wrong-Password-1" },
  ]) {
    await assert.rejects(
      service.login(creds),
      (err) => err.statusCode === 401 && err.code === "invalid_credentials" && err.message === "Invalid email or password.",
    );
  }
});

test("password reset is single-use, enforces strength, revokes sessions and invalidates the old password", async () => {
  const { mailer, service } = setup();
  await service.register({ email: "alice@example.com", password: PASSWORD });
  const session = await service.login({ email: "alice@example.com", password: PASSWORD });

  await service.forgotPassword("ALICE@example.com");
  const firstReset = mailer.sent.find((m) => m.type === "password_reset");
  assert.ok(firstReset);
  assert.equal(firstReset.to, "alice@example.com");

  // A second request replaces the previous token.
  await service.forgotPassword("alice@example.com");
  assert.equal(mailer.sent.filter((m) => m.type === "password_reset").length, 2);
  await assert.rejects(
    service.resetPassword({ rawToken: firstReset.token, newPassword: NEW_PASSWORD }),
    (err) => err.code === "invalid_token",
  );

  const freshReset = mailer.sent.filter((m) => m.type === "password_reset").at(-1);

  // Weak new passwords are rejected before the token is consumed.
  await assert.rejects(
    service.resetPassword({ rawToken: freshReset.token, newPassword: "weakpassword" }),
    (err) =>
      err.statusCode === 422 &&
      err.code === "validation_error" &&
      err.details?.fieldErrors?.password?.length > 0,
  );

  await service.resetPassword({ rawToken: freshReset.token, newPassword: NEW_PASSWORD });

  // Existing sessions are revoked.
  assert.equal(await service.authenticateSession(session.rawToken), null);

  // Token cannot be used twice.
  await assert.rejects(
    service.resetPassword({ rawToken: freshReset.token, newPassword: "Even-Newer-Pass8" }),
    (err) => err.code === "invalid_token",
  );

  // Old password no longer works, new one does.
  await assert.rejects(service.login({ email: "alice@example.com", password: PASSWORD }));
  assert.ok(await service.login({ email: "alice@example.com", password: NEW_PASSWORD }));
});

test("forgotPassword is silent for unknown emails and expired tokens are rejected", async () => {
  const { repo, mailer, service } = setup();
  await service.forgotPassword("nobody@example.com");
  assert.equal(mailer.sent.length, 0);

  await service.register({ email: "alice@example.com", password: PASSWORD });
  await service.forgotPassword("alice@example.com");
  const reset = mailer.sent.find((m) => m.type === "password_reset");
  for (const record of repo.resets.values()) record.expiresAt = new Date(Date.now() - 1000);

  await assert.rejects(
    service.resetPassword({ rawToken: reset.token, newPassword: NEW_PASSWORD }),
    (err) => err.code === "invalid_token",
  );
});

test("deleteAccount requires the right password and removes all user data", async () => {
  const { repo, mailer, service } = setup();
  await service.register({ email: "alice@example.com", password: PASSWORD });
  const session = await service.login({ email: "alice@example.com", password: PASSWORD });
  const user = await repo.findUserByEmail("alice@example.com");
  await service.forgotPassword("alice@example.com");
  assert.equal(mailer.sent.filter((m) => m.type === "password_reset").length, 1);

  await assert.rejects(
    service.deleteAccount({ userId: user.id, password: "Wrong-Password-1" }),
    (err) => err.statusCode === 401 && err.code === "invalid_credentials" && err.message === "Password is incorrect.",
  );
  assert.equal((await repo.findUserById(user.id))?.id, user.id);

  await service.deleteAccount({ userId: user.id, password: PASSWORD });
  assert.equal(await repo.findUserById(user.id), null);
  assert.equal(await service.authenticateSession(session.rawToken), null);
  assert.equal(repo.resets.size, 0);
  assert.equal(repo.sessions.size, 0);
});

test("cleanupExpired purges expired sessions and used/expired resets but keeps users", async () => {
  const { repo, mailer, service } = setup();
  await service.register({ email: "alice@example.com", password: PASSWORD });
  const session = await service.login({ email: "alice@example.com", password: PASSWORD });
  await service.forgotPassword("alice@example.com");

  const past = new Date(Date.now() - 60_000);
  for (const s of repo.sessions.values()) s.expiresAt = past;
  for (const r of repo.resets.values()) r.expiresAt = past;
  const before = await service.cleanupExpired();
  assert.equal(before.sessions, 1);
  assert.equal(before.passwordResets, 1);
  assert.equal("emailVerifications" in before, false);
  assert.equal(await service.authenticateSession(session.rawToken), null);

  // Fresh state: users are not deleted by cleanup.
  assert.equal((await repo.findUserByEmail("alice@example.com"))?.email, "alice@example.com");
  assert.equal(mailer.sent.filter((m) => m.type === "password_reset").length, 1);
});

test("email transport failures never block register, login or forgotPassword", async () => {
  const repo = new FakeAuthRepo();
  const failingMailer = {
    async sendWelcomeEmail() { throw new Error("welcome down"); },
    async sendLoginNotificationEmail() { throw new Error("login mail down"); },
    async sendPasswordResetEmail() { throw new Error("reset down"); },
  };
  const service = new AuthService(repo, testEnv, failingMailer);

  const { user } = await service.register({ email: "alice@example.com", password: PASSWORD, name: "Alice" });
  assert.equal(user.email, "alice@example.com");
  const session = await service.login({ email: "alice@example.com", password: PASSWORD });
  assert.equal(session.rawToken.length, 64);
  await service.forgotPassword("alice@example.com");
  assert.equal(repo.resets.size, 1);
});

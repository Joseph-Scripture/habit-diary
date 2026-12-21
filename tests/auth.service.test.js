import test from "node:test";
import assert from "node:assert/strict";
import { AuthService } from "../src/services/auth.service.js";
import { FakeAuthRepo, createFakeMailer, testEnv } from "./helpers/fake-auth-repo.js";

function setup() {
  const repo = new FakeAuthRepo();
  const mailer = createFakeMailer();
  const service = new AuthService(repo, testEnv, mailer);
  return { repo, mailer, service };
}

async function registerAndVerify(service, mailer, email = "alice@example.com", password = "correct horse") {
  await service.register({ email, password, name: "Alice" });
  const mail = mailer.sent.filter((m) => m.type === "verification" && m.to === email).at(-1);
  await service.verifyEmail(mail.token);
}

test("register hashes password, sends verification, and login requires verification", async () => {
  const { repo, mailer, service } = setup();

  await service.register({ email: "alice@example.com", password: "correct horse", name: "Alice" });

  const user = await repo.findUserByEmail("alice@example.com");
  assert.ok(user.passwordHash.startsWith("$2"));
  assert.notEqual(user.passwordHash, "correct horse");
  const verification = mailer.sent.find((m) => m.type === "verification");
  assert.equal(verification.to, "alice@example.com");

  await assert.rejects(
    service.login({ email: "alice@example.com", password: "correct horse" }),
    (err) => err.code === "email_not_verified" && err.statusCode === 403,
  );

  await service.verifyEmail(verification.token);
  assert.ok((await repo.findUserByEmail("alice@example.com")).emailVerifiedAt);

  const session = await service.login({ email: "alice@example.com", password: "correct horse" });
  assert.equal(session.rawToken.length, 64);
  const authenticated = await service.authenticateSession(session.rawToken);
  assert.equal(authenticated.email, "alice@example.com");
  assert.equal(authenticated.passwordHash, undefined);

  // Verification tokens are single-use.
  await assert.rejects(service.verifyEmail(verification.token), (err) => err.code === "invalid_token");
});

test("registering an existing email gives the same outcome shape and notifies the owner", async () => {
  const { repo, mailer, service } = setup();

  const first = await service.register({ email: "alice@example.com", password: "correct horse" });
  const second = await service.register({ email: "alice@example.com", password: "another horse" });

  assert.equal(first.created, true);
  assert.equal(second.created, false);
  assert.equal(repo.users.size, 1);
  assert.equal(mailer.sent.filter((m) => m.type === "account_exists").length, 1);
  assert.equal(mailer.sent.filter((m) => m.type === "verification").length, 1);
});

test("login rejects unknown users and wrong passwords without leaking which failed", async () => {
  const { mailer, service } = setup();
  await registerAndVerify(service, mailer);

  for (const creds of [
    { email: "nobody@example.com", password: "correct horse" },
    { email: "alice@example.com", password: "wrong password" },
  ]) {
    await assert.rejects(
      service.login(creds),
      (err) => err.statusCode === 401 && err.code === "invalid_credentials" && err.message === "Invalid email or password.",
    );
  }
});

test("password reset is single-use, revokes sessions, and invalidates the old password", async () => {
  const { repo, mailer, service } = setup();
  await registerAndVerify(service, mailer);
  const session = await service.login({ email: "alice@example.com", password: "correct horse" });

  await service.forgotPassword("alice@example.com");
  const reset = mailer.sent.find((m) => m.type === "password_reset");
  assert.ok(reset);
  assert.equal(mailer.sent.filter((m) => m.type === "password_reset").length, 1);

  // A second request replaces the previous token.
  await service.forgotPassword("alice@example.com");
  await assert.rejects(
    service.resetPassword({ rawToken: reset.token, newPassword: "brand new password" }),
    (err) => err.code === "invalid_token",
  );

  const freshReset = mailer.sent.filter((m) => m.type === "password_reset").at(-1);
  await service.resetPassword({ rawToken: freshReset.token, newPassword: "brand new password" });

  // Existing sessions are revoked.
  assert.equal(await service.authenticateSession(session.rawToken), null);

  // Token cannot be used twice.
  await assert.rejects(
    service.resetPassword({ rawToken: freshReset.token, newPassword: "even newer password" }),
    (err) => err.code === "invalid_token",
  );

  // Old password no longer works, new one does.
  await assert.rejects(service.login({ email: "alice@example.com", password: "correct horse" }));
  assert.ok(await service.login({ email: "alice@example.com", password: "brand new password" }));
});

test("forgotPassword is silent for unknown emails and expired tokens are rejected", async () => {
  const { repo, mailer, service } = setup();
  await service.forgotPassword("nobody@example.com");
  assert.equal(mailer.sent.length, 0);

  await registerAndVerify(service, mailer);
  await service.forgotPassword("alice@example.com");
  const reset = mailer.sent.find((m) => m.type === "password_reset");
  for (const record of repo.resets.values()) record.expiresAt = new Date(Date.now() - 1000);

  await assert.rejects(
    service.resetPassword({ rawToken: reset.token, newPassword: "brand new password" }),
    (err) => err.code === "invalid_token",
  );
});

test("deleteAccount requires the right password and removes all user data", async () => {
  const { repo, mailer, service } = setup();
  await registerAndVerify(service, mailer);
  const session = await service.login({ email: "alice@example.com", password: "correct horse" });
  const user = await repo.findUserByEmail("alice@example.com");

  await assert.rejects(
    service.deleteAccount({ userId: user.id, password: "wrong password" }),
    (err) => err.statusCode === 401,
  );
  assert.equal((await repo.findUserById(user.id))?.id, user.id);

  await service.deleteAccount({ userId: user.id, password: "correct horse" });
  assert.equal(await repo.findUserById(user.id), null);
  assert.equal(await service.authenticateSession(session.rawToken), null);
  assert.equal(repo.resets.size, 0);
  assert.equal(repo.verifications.size, 0);
});

test("cleanupExpired purges expired sessions, verifications and used/expired resets", async () => {
  const { repo, mailer, service } = setup();
  await registerAndVerify(service, mailer);
  const session = await service.login({ email: "alice@example.com", password: "correct horse" });
  await service.forgotPassword("alice@example.com");

  const past = new Date(Date.now() - 60_000);
  for (const s of repo.sessions.values()) s.expiresAt = past;
  for (const r of repo.resets.values()) r.expiresAt = past;
  const before = await service.cleanupExpired();
  assert.equal(before.sessions, 1);
  assert.equal(before.passwordResets, 1);
  assert.equal(await service.authenticateSession(session.rawToken), null);

  // Fresh state: users are not deleted by cleanup.
  assert.equal((await repo.findUserByEmail("alice@example.com"))?.email, "alice@example.com");
});

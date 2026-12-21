import test from "node:test";
import assert from "node:assert/strict";
import { ProfileService } from "../src/services/profile.service.js";
import { FakeAuthRepo } from "./helpers/fake-auth-repo.js";

async function setup() {
  const repo = new FakeAuthRepo();
  const service = new ProfileService(repo);
  await repo.createUser({ email: "alice@example.com", name: "Alice", passwordHash: "hash" });
  const user = await repo.findUserByEmail("alice@example.com");
  return { repo, service, user };
}

test("getProfile returns defaults and 404 for a missing user", async () => {
  const { service, user } = await setup();

  const profile = await service.getProfile(user.id);
  assert.equal(profile.email, "alice@example.com");
  assert.equal(profile.timezone, "Africa/Douala");
  assert.equal(profile.locale, "en");

  await assert.rejects(
    service.getProfile("00000000-0000-0000-0000-000000000000"),
    (err) => err.statusCode === 404 && err.code === "not_found",
  );
});

test("updateProfile updates only provided fields, normalizes values and never touches email or password", async () => {
  const { repo, service, user } = await setup();

  const updated = await service.updateProfile(user.id, {
    name: "  Alice Cooper  ",
    timezone: " Europe/Paris ",
    locale: "FR",
  });

  assert.equal(updated.name, "Alice Cooper");
  assert.equal(updated.timezone, "Europe/Paris");
  assert.equal(updated.locale, "fr");
  assert.equal(updated.email, "alice@example.com");
  assert.equal(updated.passwordHash, undefined);

  const stored = await repo.findUserByEmail("alice@example.com");
  assert.equal(stored.passwordHash, "hash");
  assert.equal(stored.createdAt, user.createdAt);

  const nameOnly = await service.updateProfile(user.id, { name: "Alicia" });
  assert.equal(nameOnly.name, "Alicia");
  assert.equal(nameOnly.timezone, "Europe/Paris");
  assert.equal(nameOnly.locale, "fr");

  const cleared = await service.updateProfile(user.id, { name: "   " });
  assert.equal(cleared.name, null);
  assert.equal((await service.updateProfile(user.id, { name: null })).name, null);
});

test("updateProfile rejects a timezone not accepted by PostgreSQL with 422 fieldErrors", async () => {
  const { service, user } = await setup();

  await assert.rejects(
    service.updateProfile(user.id, { name: "Changed", timezone: "Mars/Olympus" }),
    (err) =>
      err.statusCode === 422 &&
      err.code === "validation_error" &&
      err.details?.fieldErrors?.timezone?.[0]?.includes("Invalid IANA timezone"),
  );

  const still = await service.getProfile(user.id);
  assert.equal(still.name, "Alice");
  assert.equal(still.timezone, "Africa/Douala");
});

test("updateProfile validates name, timezone, locale and requires at least one field", async () => {
  const { service, user } = await setup();
  const cases = [
    [{}, "request"],
    [{ email: "new@example.com" }, "request"],
    [{ name: 5 }, "name"],
    [{ name: "x".repeat(101) }, "name"],
    [{ timezone: 123 }, "timezone"],
    [{ timezone: "   " }, "timezone"],
    [{ timezone: "x".repeat(101) }, "timezone"],
    [{ locale: "de" }, "locale"],
    [{ locale: null }, "locale"],
  ];

  for (const [changes, field] of cases) {
    await assert.rejects(
      service.updateProfile(user.id, changes),
      (err) =>
        err.statusCode === 422 &&
        err.code === "validation_error" &&
        Array.isArray(err.details?.fieldErrors?.[field]) &&
        err.details.fieldErrors[field].length > 0,
      `expected 422 for ${JSON.stringify(changes)}`,
    );
  }

  const stored = await service.getProfile(user.id);
  assert.equal(stored.name, "Alice");
  assert.equal(stored.email, "alice@example.com");
  assert.equal(stored.timezone, "Africa/Douala");
  assert.equal(stored.locale, "en");
});

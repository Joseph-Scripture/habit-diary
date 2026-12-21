import test from "node:test";
import assert from "node:assert/strict";
import { appDay } from "../src/lib/diary-day.js";

test("appDay rolls the diary day over at 03:00 local time (UTC and Africa/Douala)", () => {
  // UTC: 02:59:59 belongs to the previous diary day, 03:00 starts the new one.
  assert.equal(appDay(new Date("2026-12-21T02:59:59.999Z"), "Etc/UTC"), "2026-12-20");
  assert.equal(appDay(new Date("2026-12-21T03:00:00.000Z"), "Etc/UTC"), "2026-12-21");

  // Africa/Douala is UTC+1 all year: local 03:00 is 02:00 UTC.
  assert.equal(appDay(new Date("2026-12-21T01:59:59.999Z"), "Africa/Douala"), "2026-12-20");
  assert.equal(appDay(new Date("2026-12-21T02:00:00.000Z"), "Africa/Douala"), "2026-12-21");
});

test("appDay handles DST offsets in Europe/Paris and America/New_York", () => {
  // Europe/Paris summer (UTC+2): local 03:00 is 01:00 UTC.
  assert.equal(appDay(new Date("2026-06-21T00:59:59.999Z"), "Europe/Paris"), "2026-06-20");
  assert.equal(appDay(new Date("2026-06-21T01:00:00.000Z"), "Europe/Paris"), "2026-06-21");
  // Europe/Paris winter (UTC+1): local 03:00 is 02:00 UTC.
  assert.equal(appDay(new Date("2026-12-21T01:59:59.999Z"), "Europe/Paris"), "2026-12-20");
  assert.equal(appDay(new Date("2026-12-21T02:00:00.000Z"), "Europe/Paris"), "2026-12-21");

  // America/New_York winter (UTC-5): local 03:00 is 08:00 UTC.
  assert.equal(appDay(new Date("2026-12-21T07:59:59.999Z"), "America/New_York"), "2026-12-20");
  assert.equal(appDay(new Date("2026-12-21T08:00:00.000Z"), "America/New_York"), "2026-12-21");
  // America/New_York summer (UTC-4): local 03:00 is 07:00 UTC.
  assert.equal(appDay(new Date("2026-06-21T06:59:59.999Z"), "America/New_York"), "2026-06-20");
  assert.equal(appDay(new Date("2026-06-21T07:00:00.000Z"), "America/New_York"), "2026-06-21");
});

test("changing timezone changes the diary day for the same instant", () => {
  const instant = new Date("2026-12-21T02:30:00.000Z");
  assert.equal(appDay(instant, "Africa/Douala"), "2026-12-21");
  assert.equal(appDay(instant, "America/New_York"), "2026-12-20");
});

test("appDay rejects invalid timezones and invalid instants", () => {
  assert.throws(() => appDay(new Date(), "Mars/Olympus"), RangeError);
  assert.throws(() => appDay(new Date("not-a-date"), "Africa/Douala"), RangeError);
});

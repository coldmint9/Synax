import { expect, it } from "vitest";
import { decideSessionRetirement, DEFAULT_RETIRE_DAYS } from "../session-storage-retirement.js";

const NOW = Date.parse("2026-11-04T12:00:00.000Z");
const daysAgo = (days: number) => new Date(NOW - days * 86_400_000).toISOString();

it("reclaims what the user already archived or deleted, whatever its age", () => {
  expect(decideSessionRetirement({ deletedAt: daysAgo(0) }, { now: NOW })).toEqual({ retire: true, reason: "deleted" });
  expect(decideSessionRetirement({ archivedAt: daysAgo(0) }, { now: NOW })).toEqual({ retire: true, reason: "archived" });
});

it("reclaims a finished session only after the idle window", () => {
  expect(decideSessionRetirement(
    { status: "completed", updatedAt: daysAgo(DEFAULT_RETIRE_DAYS + 1) },
    { now: NOW },
  )).toEqual({ retire: true, reason: "idle" });

  expect(decideSessionRetirement(
    { status: "completed", updatedAt: daysAgo(DEFAULT_RETIRE_DAYS - 1) },
    { now: NOW },
  )).toEqual({ retire: false, reason: "recent" });
});

it("never reclaims a session that could still make progress", () => {
  for (const status of ["running", "queued", "waiting_input", "waiting_permission", "", undefined]) {
    expect(decideSessionRetirement({ status, updatedAt: daysAgo(365) }, { now: NOW })).toEqual({
      retire: false,
      reason: "active",
    });
  }
});

it("keeps a session whose timestamp cannot be read", () => {
  expect(decideSessionRetirement({ status: "completed", updatedAt: null }, { now: NOW }))
    .toEqual({ retire: false, reason: "active" });
  expect(decideSessionRetirement({ status: "completed", updatedAt: "not a date" }, { now: NOW }))
    .toEqual({ retire: false, reason: "active" });
});

it("honours a configured window", () => {
  const facts = { status: "failed", updatedAt: daysAgo(10) };
  expect(decideSessionRetirement(facts, { now: NOW, retireDays: 7 }).retire).toBe(true);
  expect(decideSessionRetirement(facts, { now: NOW, retireDays: 30 }).retire).toBe(false);
});

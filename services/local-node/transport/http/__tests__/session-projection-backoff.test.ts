import { expect, it } from "vitest";
import {
  createProjectionBackoff,
  isRuntimeSessionId,
  PROJECTION_MISSING_BACKOFF_MS,
} from "../session-projection-backoff.js";

it("only lets the runtime decide about ids that could be a session", () => {
  
  expect(isRuntimeSessionId("ars_53e53f57d4da46caaa066ee2d9454cc0")).toBe(true);
  expect(isRuntimeSessionId("ars_fork_53e53f57d4da46caaa066ee2d9454cc0")).toBe(true);
  
  expect(isRuntimeSessionId("auto-resume")).toBe(false);
  expect(isRuntimeSessionId("session-a63ff7c7-d983-4fda-ac3f-83a2a2e4a5f7")).toBe(false);
  expect(isRuntimeSessionId("terminals:ws_60e512cf")).toBe(false);
  
  expect(isRuntimeSessionId("planner-session-1")).toBe(true);
});

it("skips an absent id only for the window it was remembered in", () => {
  let now = 1_000;
  const backoff = createProjectionBackoff(() => now);
  const id = "session-a63ff7c7-d983-4fda-ac3f-83a2a2e4a5f7";

  expect(backoff.blocked(id)).toBe(false);
  backoff.remember(id);
  expect(backoff.blocked(id)).toBe(true);

  
  now += PROJECTION_MISSING_BACKOFF_MS - 1;
  expect(backoff.blocked(id)).toBe(true);

  
  now += 1;
  expect(backoff.blocked(id)).toBe(false);
  
  expect(backoff.size).toBe(0);
});

it("forgets an id as soon as the client can name it again", () => {
  const backoff = createProjectionBackoff(() => 0);
  backoff.remember("ars_1");
  expect(backoff.blocked("ars_1")).toBe(true);
  backoff.forget("ars_1");
  expect(backoff.blocked("ars_1")).toBe(false);
});

it("bounds what a polling client can make the server remember", () => {
  const backoff = createProjectionBackoff(() => 0);
  for (let index = 0; index < 2_000; index += 1) backoff.remember(`session-${index}`);
  expect(backoff.size).toBeLessThanOrEqual(512);
  expect(backoff.blocked("session-1999")).toBe(true);
});

import { afterEach, expect, it } from "vitest";
import { RunCoordinator } from "../run-coordinator.js";
import {
  forgetSessionEngineRun,
  stopSessionEngineWatch,
  trackSessionEngineRun,
} from "../session-engine-lifecycle.js";

afterEach(() => {
  forgetSessionEngineRun("s_engine");
  stopSessionEngineWatch();
});

it("counts a live engine run as session activity", () => {
  const coordinator = new RunCoordinator();

  
  expect(coordinator.isActive("s_engine")).toBe(false);

  trackSessionEngineRun("s_engine", "r_engine");

  
  expect(coordinator.isActive("s_engine")).toBe(true);
  expect(coordinator.activeSessionIds()).toContain("s_engine");

  forgetSessionEngineRun("s_engine", "r_engine");
  expect(coordinator.isActive("s_engine")).toBe(false);
  expect(coordinator.activeSessionIds()).not.toContain("s_engine");
});

it("reports no activity once the settled run was already released", () => {
  const coordinator = new RunCoordinator();
  trackSessionEngineRun("s_engine", "r_engine");
  forgetSessionEngineRun("s_engine");

  expect(coordinator.isActive("s_engine")).toBe(false);
  expect(coordinator.activeSessionIds()).toEqual([]);
});

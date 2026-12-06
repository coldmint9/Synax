import { beforeEach, describe, expect, it, vi } from "vitest";
import { agentSessionRuntime } from "../session-runtime.js";
import { agentRuntimeStore } from "../session-store.js";
import { RunCoordinator } from "../run-coordinator.js";
import {
  plannerSessionInput,
  resetAgentRuntimeFixtures,
} from "./agent-runtime-fixtures.js";

describe("residual stop cleanup", () => {
  beforeEach(async () => {
    await resetAgentRuntimeFixtures();
  });

  it("keeps a failed stop out of the user's way and clears the fence once the process is gone", async () => {
    const session = agentSessionRuntime.create(plannerSessionInput);
    let attempts = 0;
    const coordinator = new RunCoordinator({
      interrupt: vi.fn(async () => {
        attempts += 1;
        if (attempts === 1)
          throw new Error(
            "Timed out while waiting for active agent runtime sessions to stop.",
          );
      }),
    });

    
    await expect(
      coordinator.interrupt(session.id, "User stopped run.", () =>
        agentSessionRuntime.interrupt(session.id),
      ),
    ).rejects.toThrow(/Timed out/);
    expect(
      (
        agentRuntimeStore.getSession(session.id).sessionMetadata
          ?.runtimeControl as { state?: string } | undefined
      )?.state,
    ).toBe("unconfirmed");

    
    await vi.waitFor(
      () => {
        expect(
          agentRuntimeStore.getSession(session.id).sessionMetadata
            ?.runtimeControl ?? null,
        ).toBeNull();
      },
      { timeout: 5_000 },
    );
    expect(coordinator.isActive(session.id)).toBe(false);
    expect(attempts).toBeGreaterThan(1);
  });

  it("does not retry after the session moved on to a newer run", async () => {
    const session = agentSessionRuntime.create(plannerSessionInput);
    let confirmations = 0;
    const coordinator = new RunCoordinator({
      interrupt: vi.fn(async () => {
        confirmations += 1;
        throw new Error("Execution shutdown could not be confirmed.");
      }),
    });

    await expect(
      coordinator.interrupt(session.id, "User stopped run."),
    ).rejects.toThrow(/could not be confirmed/);
    
    await vi.waitFor(() => expect(confirmations).toBeGreaterThan(1), {
      timeout: 5_000,
    });
    const internal = coordinator as unknown as {
      owners: Map<string, unknown>;
    };
    internal.owners.delete(session.id);
    const settled = confirmations;
    await new Promise((resolve) => setTimeout(resolve, 800));
    expect(confirmations).toBe(settled);
  });

  it("starts a fresh stop attempt and runs its finalizer when interrupted again after a failure", async () => {
    const session = agentSessionRuntime.create(plannerSessionInput);
    let attempts = 0;
    const coordinator = new RunCoordinator({
      interrupt: vi.fn(async () => {
        attempts += 1;
        if (attempts === 1) throw new Error("Execution shutdown could not be confirmed.");
      }),
    });
    const first = vi.fn();
    const second = vi.fn();

    await expect(
      coordinator.interrupt(session.id, "User stopped run.", first),
    ).rejects.toThrow(/could not be confirmed/);
    
    await expect(
      coordinator.interrupt(session.id, "User stopped run.", second),
    ).resolves.toBeUndefined();

    expect(attempts).toBe(2);
    expect(first).toHaveBeenCalledTimes(1);
    expect(second).toHaveBeenCalledTimes(1);
    expect(coordinator.isActive(session.id)).toBe(false);
    expect(
      agentRuntimeStore.getSession(session.id).sessionMetadata?.runtimeControl ?? null,
    ).toBeNull();
  });
});

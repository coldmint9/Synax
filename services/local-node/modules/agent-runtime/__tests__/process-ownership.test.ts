import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { controlCommand } = vi.hoisted(() => ({
  controlCommand: vi.fn(),
}));

vi.mock("../sidecar/runtime-facade.js", () => ({
  runtimeFacade: { controlCommand },
}));

import {
  liveBackgroundLeaseSessionIds,
  prepareOwnedProcess,
  recordOwnedPid,
  releaseOwnedProcess,
  waitForAuthoritativeLease,
} from "../process-ownership.js";
import { runWithExecutionContext } from '../../../infrastructure/runtime/execution-context.js';

describe("authoritative process lease mirroring", () => {
  beforeEach(() => {
    vi.stubEnv("SYNAX_RUNTIME_SIDECAR_STREAM", "authoritative");
    controlCommand.mockReset();
    controlCommand.mockResolvedValue({});
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("serializes and coalesces rapid updates for one lease", async () => {
    let releaseFirst!: () => void;
    const firstWrite = new Promise<void>((resolve) => { releaseFirst = resolve; });
    controlCommand.mockImplementationOnce(async () => {
      await firstWrite;
      return {};
    });

    const ticket = prepareOwnedProcess("test", true, { sessionId: "s", background: true });
    recordOwnedPid(ticket.id, 100);
    recordOwnedPid(ticket.id, 101);
    releaseOwnedProcess(ticket.id);
    releaseFirst();
    await waitForAuthoritativeLease(ticket.id);

    expect(controlCommand.mock.calls.length).toBeLessThan(4);
    expect(controlCommand.mock.calls.at(-1)?.[0]).toMatchObject({
      operation: "lease_close",
      payload: { leaseId: ticket.id },
    });
  });

  it('registers the final PID once and carries the launching execution identity', async () => {
    const owner = { sessionId: 's', runId: 'r', epoch: 'generation', hostId: 'host' };
    const ticket = runWithExecutionContext(owner, () => {
      const ticket = prepareOwnedProcess('test', true);
      recordOwnedPid(ticket.id, 123);
      return ticket;
    });
    await waitForAuthoritativeLease(ticket.id);
    expect(controlCommand).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      operation: 'lease_open', payload: expect.objectContaining({ pid: 123, executionLease: owner }),
    }));
    releaseOwnedProcess(ticket.id);
    await waitForAuthoritativeLease(ticket.id);
  });

  it('keeps the process gate closed until an update arriving during a write is durable', async () => {
    let first!: () => void; let second!: () => void;
    const gate1 = new Promise<void>(resolve => { first = resolve; });
    const gate2 = new Promise<void>(resolve => { second = resolve; });
    controlCommand.mockImplementationOnce(() => gate1).mockImplementationOnce(() => gate2);
    const ticket = prepareOwnedProcess('test', true, { sessionId: 's' });
    await vi.waitFor(() => expect(controlCommand).toHaveBeenCalledOnce());
    recordOwnedPid(ticket.id, 456);
    let acknowledged = false;
    const waiting = waitForAuthoritativeLease(ticket.id).then(() => { acknowledged = true; });
    first();
    await vi.waitFor(() => expect(controlCommand).toHaveBeenCalledTimes(2));
    expect(acknowledged).toBe(false);
    expect(controlCommand.mock.calls[0][0].requestId).not.toBe(controlCommand.mock.calls[1][0].requestId);
    second(); await waiting;
    releaseOwnedProcess(ticket.id); await waitForAuthoritativeLease(ticket.id);
  });

  it('lists only the sessions whose background tasks are still running', async () => {
    const background = prepareOwnedProcess('npm run dev', true, { sessionId: 's-bg', background: true });
    const foreground = prepareOwnedProcess('rg foo', true, { sessionId: 's-fg' });
    recordOwnedPid(background.id, 700);
    recordOwnedPid(foreground.id, 701);

    
    expect(liveBackgroundLeaseSessionIds()).toContain('s-bg');
    expect(liveBackgroundLeaseSessionIds()).not.toContain('s-fg');

    releaseOwnedProcess(background.id);
    releaseOwnedProcess(foreground.id);
    expect(liveBackgroundLeaseSessionIds()).not.toContain('s-bg');
    await waitForAuthoritativeLease(background.id);
  });
});

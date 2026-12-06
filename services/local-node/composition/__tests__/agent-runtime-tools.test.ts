import { expect, it, vi } from "vitest";
import * as mergeWorker from "../../modules/agent-runtime/conversation-git/worker.js";
import { runCoordinator } from "../../modules/agent-runtime/run-coordinator.js";
import { dispatchQueuedChildInput } from "../../modules/agent-runtime/subagent-orchestrator.js";
import { toolRegistry } from "../../modules/agent-runtime/tool-registry.js";
import { ensureAgentRuntimeToolsRegistered } from "../agent-runtime-tools.js";

it("mounts execution tools at startup and submits merge turns unattended", async () => {
  const createWorker = vi.spyOn(mergeWorker, "createConversationMergeWorker");
  const registerProvider = vi.spyOn(toolRegistry, "registerProvider");
  const attachChildQueue = vi.spyOn(runCoordinator, "attachChildQueueDispatcher");
  const submit = vi.spyOn(runCoordinator, "submitAsync").mockResolvedValue({ run: {} as never, reused: false });
  try {
    ensureAgentRuntimeToolsRegistered();
    ensureAgentRuntimeToolsRegistered();

    expect(toolRegistry.list().map((tool) => tool.id)).toEqual(expect.arrayContaining([
      "git.merge.create", "git.pr.read", "subagent.delegate", "subagent.lifecycle",
      "session.tail", "session.wait", "session.send", "session.control",
    ]));
    expect(registerProvider).toHaveBeenCalledExactlyOnceWith(mergeWorker.conversationMergeWorkerToolProvider);
    expect(attachChildQueue).toHaveBeenCalledExactlyOnceWith(dispatchQueuedChildInput);
    expect(createWorker).toHaveBeenCalledTimes(1);

    const runs = createWorker.mock.calls[0][0];
    await runs.submit({ sessionId: "child", message: "Continue merge", requestId: "merge:child:2", mode: "continue" });
    expect(submit).toHaveBeenCalledExactlyOnceWith(
      "child", { message: "Continue merge" }, "merge:child:2", "continue", { unattended: true },
    );
  } finally {
    vi.restoreAllMocks();
  }
});

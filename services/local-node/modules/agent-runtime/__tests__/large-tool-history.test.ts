import { beforeEach, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { ensureTestRuntime } from "../../../../test-fixtures/rust-runtime.js";
import { runtimeClient, persistEntity } from "../sidecar/runtime-repository.js";
import { readHistoryList } from "../sidecar/history-pages.js";
import { readExternalizedValue } from "../sidecar/history-entity-assets.js";
import { isExternalizedRef } from "../sidecar/history-entity-budget.js";
import { runtimeAssets } from "../sidecar/runtime-asset-repository.js";
import { boundedStreamChunk, streamBatchGroups } from "../runtime-stream-projection.js";
import type { AgentRunStreamChunk, ToolCallRecord } from "../contracts.js";

beforeEach(ensureTestRuntime);

it.each([
  { projectId: undefined, label: "retains a large result preview when its project is unavailable" },
  { projectId: "test", label: "stores a large result as a bound asset when its project is known" },
])("$label while keeping the live preview bounded", async ({ projectId }) => {
  const sessionId = `ars_${randomUUID().replaceAll("-", "")}`;
  await runtimeClient().seedUi(sessionId, Buffer.from(JSON.stringify({ id: sessionId, projectId: "test", status: "completed", activeRunId: null, pendingResumeToken: null, blockedReason: null, updatedAt: new Date().toISOString() })));
  const tool = { id: "large-result", sessionId, runId: "r", stepId: "step", toolId: "rg", status: "completed",
    inputSummary: "search", outputSummary: "Large result", inputRef: {}, outputRef: { text: "结果".repeat(250_000) },
    startedAt: new Date().toISOString(), endedAt: new Date().toISOString() } as ToolCallRecord;
  await persistEntity(sessionId, "runtime.tool_call", tool, projectId);
  const saved = await readHistoryList<ToolCallRecord>(runtimeClient(), sessionId, "list_tool_calls");
  const output = saved[0].outputRef;
  if (projectId) {
    if (!isExternalizedRef(output)) throw new Error("Expected an externalized history result.");
    await expect(runtimeAssets.hasAssetBinding(sessionId, output.assetId)).resolves.toBe(true);
    await expect(readExternalizedValue(output)).resolves.toEqual(tool.outputRef);
  } else {
    expect(output).toMatchObject({ externalized: false, preview: expect.any(String) });
  }
  const chunk: AgentRunStreamChunk = { type: "tool_result", runId: "r", stepId: "step", toolCall: tool };
  const preview = boundedStreamChunk(chunk);
  expect(Buffer.byteLength(JSON.stringify(preview))).toBeLessThan(8192);
  expect(preview).toMatchObject({ toolCall: { id: tool.id, outputRef: null } });
});

it("splits stream bursts by encoded bytes before allocating producer sequence numbers", () => {
  const chunks = Array.from({ length: 40 }, () => ({ type: "message_delta", runId: "r", stepId: "s", delta: "中".repeat(10_000) }) as AgentRunStreamChunk);
  const groups = streamBatchGroups(chunks);
  expect(groups.length).toBeGreaterThan(1);
  expect(groups.flat()).toEqual(chunks);
  for (const group of groups) expect(Buffer.byteLength(JSON.stringify(group))).toBeLessThan(512 * 1024);
});

import { describe, expect, it } from "vitest";
import type { AgentSession } from "../../../adapters/transport/agentRuntime";
import type { ToolCallView, TurnContentBlock } from "../buildInterleavedTurns";
import {
  childForSubagentCall,
  isSubagentDelegationCall,
  readSubagentCallTask,
  readSubagentCallTaskSummary,
  readSubagentSessionId,
  withSubagentCards,
} from "../subagentCallMatch";

const PARENT = "parent-1";

function child(id: string, createdAt: string, parentSessionId = PARENT) {
  return { id, parentSessionId, createdAt, status: "running" } as AgentSession;
}

function call(partial: Partial<ToolCallView> = {}): ToolCallView {
  return {
    id: "call-1",
    toolId: "subagent.delegate",
    inputSummary: "前端筛查",
    outputSummary: "",
    status: "running",
    category: "task",
    duration: null,
    mutability: "task",
    ...partial,
  };
}

const pendingRows = (rows: TurnContentBlock[]) =>
  rows.flatMap((row) => (row.type === "sub_session_pending" ? [row] : []));

const toolBlock = (value: ToolCallView): TurnContentBlock => ({
  type: "tool_call",
  call: value,
});

describe("subagent delegation records", () => {
  it("recognizes both delegation tools and ignores ordinary calls", () => {
    expect(isSubagentDelegationCall({ toolId: "subagent.delegate" })).toBe(true);
    expect(isSubagentDelegationCall({ toolId: "subagent.lifecycle" })).toBe(true);
    
    expect(isSubagentDelegationCall({ toolId: "subagent_delegate" })).toBe(true);
    expect(isSubagentDelegationCall({ toolId: "subagent_lifecycle" })).toBe(true);
    expect(isSubagentDelegationCall({ toolId: "file.read" })).toBe(false);
  });

  it("reads the delegated task from a live summary before the child exists", () => {
    const full = JSON.stringify({
      action: "start",
      name: "结构",
      prompt: "梳理仓库顶层目录结构",
    });
    expect(readSubagentCallTaskSummary(full)).toEqual({
      action: "start",
      name: "结构",
      prompt: "梳理仓库顶层目录结构",
    });
    const cut = `{"name":"结构","actionTitle":"Repo structure map","prompt":"梳理仓库顶层目录结构，要求：\\n1. 用 file.list`;
    expect(readSubagentCallTaskSummary(cut)).toMatchObject({
      name: "结构",
      prompt: expect.stringContaining("梳理仓库顶层目录结构"),
    });
    expect(readSubagentCallTaskSummary("not json")).toBeUndefined();
  });

  it("reads the delegated task from the call input", () => {
    expect(
      readSubagentCallTask({
        action: "start",
        name: "前哨",
        prompt: "筛查改动面",
      }),
    ).toEqual({ action: "start", name: "前哨", prompt: "筛查改动面" });
    expect(readSubagentCallTask({ profile: { name: "审查员" } })).toEqual({
      name: "审查员",
    });
    expect(readSubagentCallTask({ action: "list" })).toEqual({ action: "list" });
    expect(readSubagentCallTask("plain")).toBeUndefined();
  });

  it("reads the child id from every shape a record exposes", () => {
    expect(readSubagentSessionId({ childSessionId: "c-1" })).toBe("c-1");
    expect(readSubagentSessionId({ taskId: "c-2" })).toBe("c-2");
    expect(readSubagentSessionId({ result: { childSessionId: "c-3" } })).toBe("c-3");
    expect(readSubagentSessionId({ session: { id: "c-4" } })).toBe("c-4");
    expect(readSubagentSessionId({ summary: "no id here" })).toBeNull();
  });

  it("keeps an explicit child ahead of the time heuristic", () => {
    const children = [
      child("early", "2026-01-01T00:00:01.000Z"),
      child("named", "2026-01-01T00:05:00.000Z"),
    ];
    const matched = childForSubagentCall(
      { childSessionId: "named", startedAt: "2026-01-01T00:00:02.000Z" },
      PARENT,
      children,
      new Set(),
    );
    expect(matched?.id).toBe("named");
  });
});

describe("live subagent cards", () => {
  it("renders the card from the call itself before the child exists", () => {
    const rows = withSubagentCards([toolBlock(call())], {
      parentSessionId: PARENT,
    });
    expect(rows.map((row) => row.type)).toEqual([
      "tool_call",
      "sub_session_pending",
    ]);
    expect(pendingRows(rows)[0]).toMatchObject({
      card: { callId: "call-1", status: "running", summary: "前端筛查" },
    });
  });

  it("renders a card for the engine's underscore delegation name", () => {
    const rows = withSubagentCards(
      [
        toolBlock(
          call({
            toolId: "subagent_delegate",
            inputSummary:
              '{"name":"结构","actionTitle":"Repo structure map","prompt":"梳理仓库顶层目录结构"}',
          }),
        ),
      ],
      { parentSessionId: PARENT },
    );
    expect(pendingRows(rows)).toHaveLength(1);
    expect(pendingRows(rows)[0]?.card).toMatchObject({
      name: "结构",
      prompt: "梳理仓库顶层目录结构",
    });
  });

  it("names the agent and the task a lifecycle start carries", () => {
    const rows = withSubagentCards(
      [
        toolBlock(
          call({
            toolId: "subagent.lifecycle",
            subagent: { action: "start", name: "前哨", prompt: "筛查改动面" },
          }),
        ),
      ],
      { parentSessionId: PARENT },
    );
    expect(pendingRows(rows)[0]?.card).toMatchObject({
      name: "前哨",
      prompt: "筛查改动面",
    });
  });

  it("never opens a card for a lifecycle action that starts nothing", () => {
    const blocks = [
      toolBlock(
        call({ toolId: "subagent.lifecycle", subagent: { action: "inspect" } }),
      ),
    ];
    expect(withSubagentCards(blocks, { parentSessionId: PARENT })).toEqual(
      blocks,
    );
  });

  it("keeps a failed delegation visible even when it never created a child", () => {
    const rows = withSubagentCards([toolBlock(call({ status: "failed" }))], {
      parentSessionId: PARENT,
    });
    expect(rows.map((row) => row.type)).toEqual([
      "tool_call",
      "sub_session_pending",
    ]);
    expect(pendingRows(rows)[0]?.card).toMatchObject({
      status: "failed",
      summary: "前端筛查",
    });
  });

  it("keeps a card while a settled delegation's child is still being read", () => {
    const rows = withSubagentCards(
      [toolBlock(call({ status: "completed", childSessionId: "child-a" }))],
      { parentSessionId: PARENT },
    );
    expect(rows.map((row) => row.type)).toEqual([
      "tool_call",
      "sub_session_pending",
    ]);
    expect(pendingRows(rows)[0]?.card).toMatchObject({
      status: "completed",
      childSessionId: "child-a",
    });
  });

  it("drops a completed delegation once the child list is known to be empty", () => {
    const rows = withSubagentCards(
      [toolBlock(call({ status: "completed" }))],
      { parentSessionId: PARENT, childSessions: [] },
    );
    expect(rows.map((row) => row.type)).toEqual(["tool_call"]);
  });

  it("does not re-card a completed delegation whose child already owns a card", () => {
    const running = child("child-a", "2026-01-01T00:00:20.000Z");
    const rows = withSubagentCards(
      [
        toolBlock(call({ status: "completed", childSessionId: running.id })),
        { type: "sub_session", session: running },
      ],
      { parentSessionId: PARENT, childSessions: [running] },
    );
    expect(rows.filter((row) => row.type === "sub_session")).toHaveLength(1);
    expect(pendingRows(rows)).toHaveLength(0);
  });

  it("recognizes a slim lifecycle start by its prompt and missing child", () => {
    const rows = withSubagentCards(
      [
        toolBlock(
          call({
            toolId: "subagent.lifecycle",
            subagent: { prompt: "排查改动面" },
          }),
        ),
      ],
      { parentSessionId: PARENT },
    );
    expect(pendingRows(rows)).toHaveLength(1);
    expect(pendingRows(rows)[0]?.card.prompt).toBe("排查改动面");
  });

  it("replaces the provisional card once the child is known", () => {
    const running = child("child-a", "2026-01-01T00:00:11.000Z");
    const rows = withSubagentCards(
      [toolBlock(call({ startedAt: "2026-01-01T00:00:11.000Z" }))],
      { parentSessionId: PARENT, childSessions: [running] },
    );
    expect(pendingRows(rows)).toHaveLength(0);
    expect(rows[1]).toMatchObject({
      type: "sub_session",
      session: { id: running.id },
    });
  });

  it("does not duplicate a card for a later action on the same child", () => {
    const running = child("child-a", "2026-01-01T00:00:11.000Z");
    const rows = withSubagentCards(
      [
        toolBlock(call({ id: "start", childSessionId: running.id })),
        toolBlock(
          call({
            id: "wait",
            toolId: "subagent.lifecycle",
            childSessionId: running.id,
            subagent: { action: "wait" },
          }),
        ),
      ],
      { parentSessionId: PARENT, childSessions: [running] },
    );
    expect(pendingRows(rows)).toHaveLength(0);
    expect(rows.filter((row) => row.type === "sub_session")).toHaveLength(1);
  });

  it("attaches the card to the call that carries the child id", () => {
    const running = child("child-a", "2026-01-01T00:00:20.000Z");
    const blocks = [toolBlock(call({ childSessionId: running.id }))];
    const rows = withSubagentCards(blocks, {
      parentSessionId: PARENT,
      childSessions: [running],
    });
    expect(rows.map((row) => row.type)).toEqual(["tool_call", "sub_session"]);
    expect(rows[1]).toMatchObject({ type: "sub_session", session: { id: running.id } });
  });

  it("cards every parallel underscore delegation with the same start time", () => {
    const children = [1, 2, 3, 4].map((index) =>
      child(`child-${index}`, `2026-01-01T00:00:03.00${index}Z`),
    );
    const rows = withSubagentCards(
      children.map((_, index) =>
        toolBlock(
          call({
            id: `call-${index}`,
            toolId: "subagent_delegate",
            startedAt: "2026-01-01T00:00:03.000Z",
          }),
        ),
      ),
      { parentSessionId: PARENT, childSessions: children },
    );
    expect(rows.filter((row) => row.type === "sub_session")).toHaveLength(4);
    expect(pendingRows(rows)).toHaveLength(0);
  });

  it("pairs parallel delegations by the requested agent name", () => {
    const structure = {
      ...child("child-structure", "2026-01-01T00:00:21.377Z"),
      sessionMetadata: { subagentName: "结构" },
    };
    const testing = {
      ...child("child-test", "2026-01-01T00:00:21.389Z"),
      sessionMetadata: { subagentName: "测试" },
    };
    const rows = withSubagentCards(
      [
        toolBlock(
          call({
            id: "call-test",
            toolId: "subagent_delegate",
            inputSummary: '{"name":"测试","prompt":"校验测试运行方式"}',
            startedAt: "2026-01-01T00:00:21.341Z",
          }),
        ),
        toolBlock(
          call({
            id: "call-structure",
            toolId: "subagent_delegate",
            inputSummary: '{"name":"结构","prompt":"梳理仓库结构"}',
            startedAt: "2026-01-01T00:00:21.341Z",
          }),
        ),
      ],
      { parentSessionId: PARENT, childSessions: [structure, testing] },
    );
    const cards = rows.flatMap((row) =>
      row.type === "sub_session" ? [row.session.id] : [],
    );
    expect(cards).toEqual(["child-test", "child-structure"]);
  });

  it("matches a blocking delegate that has no id yet by its start time", () => {
    const first = child("child-1", "2026-01-01T00:00:03.000Z");
    const second = child("child-2", "2026-01-01T00:00:40.000Z");
    const rows = withSubagentCards(
      [
        toolBlock(call({ id: "call-1", startedAt: "2026-01-01T00:00:02.000Z" })),
        toolBlock(call({ id: "call-2", startedAt: "2026-01-01T00:00:41.000Z" })),
      ],
      { parentSessionId: PARENT, childSessions: [first, second] },
    );
    expect(rows.filter((row) => row.type === "sub_session")).toHaveLength(2);
    expect(rows[2]).toMatchObject({ type: "sub_session", session: { id: "child-1" } });
    expect(rows[3]).toMatchObject({ type: "sub_session", session: { id: "child-2" } });
  });

  it("renders one card per child even when several calls name it", () => {
    const running = child("child-a", "2026-01-01T00:00:20.000Z");
    const rows = withSubagentCards(
      [
        toolBlock(call({ id: "start", childSessionId: running.id })),
        toolBlock(call({ id: "wait", toolId: "subagent.lifecycle", childSessionId: running.id })),
      ],
      { parentSessionId: PARENT, childSessions: [running] },
    );
    expect(rows.filter((row) => row.type === "sub_session")).toHaveLength(1);
    
    expect(rows.map((row) => row.type)).toEqual([
      "tool_call",
      "tool_call",
      "sub_session",
    ]);
  });

  it("does not re-attach a child the live snapshot already rendered", () => {
    const running = child("child-a", "2026-01-01T00:00:20.000Z");
    const rows = withSubagentCards(
      [
        toolBlock(call({ childSessionId: running.id })),
        { type: "sub_session", session: running },
      ],
      { parentSessionId: PARENT, childSessions: [running] },
    );
    expect(rows.filter((row) => row.type === "sub_session")).toHaveLength(1);
  });

  it("never hands an already-carded child to a later lifecycle record", () => {
    const running = child("child-a", "2026-01-01T00:00:20.000Z");
    const idle = child("child-b", "2026-01-01T00:00:50.000Z");
    const rows = withSubagentCards(
      [
        toolBlock(call({ id: "start", childSessionId: running.id })),
        toolBlock(
          call({
            id: "wait",
            toolId: "subagent.lifecycle",
            childSessionId: running.id,
            startedAt: "2026-01-01T00:00:21.000Z",
          }),
        ),
      ],
      { parentSessionId: PARENT, childSessions: [running, idle] },
    );
    expect(
      rows.flatMap((row) => (row.type === "sub_session" ? [row.session.id] : [])),
    ).toEqual([running.id]);
  });

  it("ignores a child that belongs to another parent", () => {
    const foreign = child("child-x", "2026-01-01T00:00:20.000Z", "other-parent");
    const rows = withSubagentCards([toolBlock(call())], {
      parentSessionId: PARENT,
      childSessions: [foreign],
    });
    expect(rows.some((row) => row.type === "sub_session")).toBe(false);
  });
});

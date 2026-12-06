import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { InterleavedTurn, ToolCallView, TurnContentBlock } from "../buildInterleavedTurns";
import { TurnBody } from "../TurnBody";
import { useShellStore } from "../../../shared/state/shellStore";
import { TranscriptSessionProvider } from "../SessionTranscriptContext";
import {
  useSessionWorkspaceStore,
  workspaceLayoutOf,
} from "../state/sessionWorkspaceStore";

const emptyTurn: InterleavedTurn = { stepId: "step-1", startedAt: "2026-01-01T00:00:00.000Z", index: 0, status: "running", duration: null, completedAt: null, blocks: [] };

let recordSeq = 0;


const record = (toolId: string, input: unknown): TurnContentBlock => {
  recordSeq += 1;
  const call: ToolCallView = {
    id: `call-${toolId}-${recordSeq}`,
    toolId,
    inputSummary: typeof input === "string" ? input : JSON.stringify(input),
    outputSummary: "done",
    status: "completed",
    category: "read",
    duration: "10ms",
    mutability: "read",
  };
  return { type: "tool_call", call };
};

function renderTurn(blocks: TurnContentBlock[], { workspacePath = "/repo" } = {}) {
  const view = render(
    <TranscriptSessionProvider sessionId="session-1" workspacePath={workspacePath}>
      <TurnBody turn={{ ...emptyTurn, blocks }} entryId="entry" isWorking />
    </TranscriptSessionProvider>,
  );
  
  fireEvent.click(view.container.querySelector(".session-process-trigger")!);
  return view;
}

function tabs() {
  return workspaceLayoutOf(useSessionWorkspaceStore.getState()).tabs;
}


function expandRecord(container: HTMLElement) {
  
  const target = container.querySelector(".bui-tool-disclosure")
    ?? container.querySelector(".bui-tool-trigger");
  if (!target) throw new Error("record disclosure is missing");
  fireEvent.click(target as Element);
}

describe("tool record file targets", () => {
  beforeEach(() => {
    useSessionWorkspaceStore.setState({ sessions: {}, layouts: {} });
    useShellStore.setState((s) => ({ preferences: { ...s.preferences, locale: "zh", sessionShowThinking: true } }));
  });

  afterEach(cleanup);

  it("opens the file a read record names in the workspace viewer", () => {
    const { container } = renderTurn([record("file.read", { path: "web/src/index.css" })]);
    expect(screen.queryByRole("button", { name: "index.css" })).toBeNull();

    expandRecord(container);
    fireEvent.click(screen.getByRole("button", { name: "index.css" }));

    expect(tabs()).toEqual([
      expect.objectContaining({ kind: "file", path: "web/src/index.css", line: null }),
    ]);
  });

  it("does not nest the file link inside the record's disclosure button", () => {
    const { container } = renderTurn([record("file.read", { path: "src/a.ts" })]);
    expect(container.querySelector(".bui-tool-target")).toBeNull();

    expandRecord(container);
    expect(container.querySelectorAll("button button")).toHaveLength(0);
    expect(container.querySelector(".bui-tool-target")).toHaveAttribute("data-file", "true");
  });

  it("keeps the rest of the record expandable next to its file link", () => {
    const { container } = renderTurn([record("file.read", { path: "src/a.ts" })]);

    fireEvent.click(container.querySelector(".bui-tool-disclosure")!);

    expect(container.querySelector(".bui-tool-disclosure")).toHaveAttribute("aria-expanded", "true");
    expect(container.querySelector(".bui-tool-details")).toHaveTextContent("done");
    expect(container.querySelector(".bui-tool")).toHaveAttribute("data-expanded", "true");
  });

  it("opens the file an edit changes", () => {
    const { container } = renderTurn([record("file.edit", {
      file_path: "src/a.ts", old_string: "a", new_string: "b",
    })]);

    expandRecord(container);
    fireEvent.click(screen.getByRole("button", { name: "a.ts" }));

    expect(tabs()).toEqual([
      expect.objectContaining({ kind: "file", path: "src/a.ts", line: null }),
    ]);
  });

  it("opens the file a multi edit changes", () => {
    const { container } = renderTurn([record("file.multi_edit", {
      file_path: "src/b.ts",
      edits: [{ old_string: "a", new_string: "b" }],
    })]);

    expandRecord(container);
    fireEvent.click(screen.getByRole("button", { name: "b.ts" }));

    expect(tabs()).toEqual([
      expect.objectContaining({ kind: "file", path: "src/b.ts", line: null }),
    ]);
  });

  it("leaves a target outside the session workspace unlinked", () => {
    const { container } = renderTurn([record("file.read", "/elsewhere/src/a.ts")]);

    expandRecord(container);
    expect(container.querySelector(".bui-tool-target")).not.toHaveAttribute("data-file");
    expect(tabs()).toEqual([]);
  });

  it("renders a shell record's command in the terminal details", () => {
    const { container } = renderTurn([record("bash", { command: "pnpm test" })]);
    expect(container.querySelector(".bui-tool-target")).toBeNull();

    expandRecord(container);
    expect(container.querySelector(".bui-tool-target")).toBeNull();
    expect(container.querySelector(".bui-tool-shell-command")?.textContent).toContain("pnpm test");
    expect(container.querySelector(".bui-tool-trigger--split")).toBeNull();
  });
});

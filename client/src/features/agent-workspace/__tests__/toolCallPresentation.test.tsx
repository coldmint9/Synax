import { fireEvent, render, waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { toolCallPresentation } from "../toolCallPresentation";
import { conversationToolPresentation } from "../conversationActivity";
import { ToolCallSummaryLine } from "../ToolCallSummaryLine";
import { ToolCallBatchSummaryLine } from "../ToolCallBatchSummaryLine";
import { ToolCallRoundPanel } from "../ToolCallRoundPanel";
import { TranscriptSessionProvider } from "../SessionTranscriptContext";
import { useSessionWorkspaceStore } from "../state/sessionWorkspaceStore";
import type { ToolCallView } from "../buildInterleavedTurns";

const call: ToolCallView = {
  id: "call-1",
  toolId: "mcp.custom-581863fe-d9f.list_database_connections",
  inputSummary: '{}',
  outputSummary: '{"connections":[{"id":"internal-123","name":"test"}]}',
  status: "completed",
  category: "read",
  duration: "607ms",
  mutability: "read",
};

const workflowAliases = [
  ["command.manage", "管理命令任务", "Manage command tasks"],
  ["subagent.lifecycle", "管理子任务", "Manage subagents"],
  ["super.plan", "编排多智能体任务", "Orchestrate multi-agent tasks"],
  ["super.message", "传递多智能体指令", "Send multi-agent directive"],
  ["super.close", "完成多智能体协同验证", "Finalize multi-agent verification"],
  ["super.clear", "清空多智能体编排", "Clear multi-agent orchestration"],
  ["plan.propose", "提交实施计划", "Propose plan"],
  ["plan.execute", "执行实施计划", "Execute plan"],
  ["goal.finish", "提交目标验收", "Submit goal acceptance"],
  ["work.checkpoint", "更新工作检查点", "Update work checkpoint"],
  ["presentation.select", "选择呈现方式", "Select presentation"],
  ["code.result", "读取执行结果", "Read execution result"],
  ["code.tools", "查找可组合工具", "Find composable tools"],
  ["code.run", "执行工具步骤", "Run tool steps"],
  ["git.merge.create", "创建合并任务", "Create merge task"],
  ["git.merge.analyze", "分析合并", "Analyze merge"],
  ["git.merge.resume", "继续合并任务", "Resume merge task"],
  ["git.merge.cancel", "取消合并任务", "Cancel merge task"],
  ["git.merge.read", "查看合并任务", "Inspect merge task"],
  ["git.merge.propose", "提交冲突解决方案", "Propose conflict resolution"],
  ["git.pr.read", "查看合并请求", "Read pull request"],
] as const;

const subagentLifecycleActions = [
  ["start", "启动子代理", "Start subagent"],
  ["list", "列出全部子代理", "List all subagents"],
  ["inspect", "查看子代理", "Inspect subagent"],
  ["wait", "等待子代理", "Wait for subagent"],
  ["message", "向子代理发送消息", "Message subagent"],
  ["pause", "暂停子代理", "Pause subagent"],
  ["resume", "恢复子代理", "Resume subagent"],
  ["cancel", "取消子代理", "Cancel subagent"],
  ["terminate", "终止子代理", "Terminate subagent"],
  ["close", "关闭子代理", "Close subagent"],
] as const;

describe("workflow tool aliases", () => {
  it.each(subagentLifecycleActions)("shows the concrete subagent action %s", (action, zh, en) => {
    const lifecycleCall = {
      ...call,
      toolId: "subagent.lifecycle",
      inputSummary: JSON.stringify({ action }),
      category: "task",
    };
    expect(toolCallPresentation(lifecycleCall, "zh").name).toBe(zh);
    expect(toolCallPresentation(lifecycleCall, "en").name).toBe(en);
    expect(conversationToolPresentation(lifecycleCall, "zh").label).toBe(`已${zh}`);
    expect(conversationToolPresentation(lifecycleCall, "en").label).toBe(`Used ${en}`);
  });

  it("renders the addressed subagent in the lifecycle action", () => {
    const lifecycleCall = {
      ...call,
      toolId: "subagent.lifecycle",
      inputSummary: JSON.stringify({ action: "message", childSessionId: "child-1234", message: "Finish the task" }),
      outputRef: { childSessionId: "child-1234", name: "林墨" },
      category: "task",
    };
    expect(toolCallPresentation(lifecycleCall, "zh").name).toBe("向林墨子代理发送消息");
    expect(toolCallPresentation(lifecycleCall, "zh").target).toBe("");
    expect(conversationToolPresentation(lifecycleCall, "zh").label).toBe("已向林墨子代理发送消息");
  });

  it("renders a highlighted Bot object that opens the child session", () => {
    const lifecycleCall = {
      ...call,
      toolId: "subagent.lifecycle",
      inputSummary: JSON.stringify({ action: "message", childSessionId: "child-1234", message: "Finish the task" }),
      outputRef: { childSessionId: "child-1234", name: "林墨" },
      category: "task",
    };
    useSessionWorkspaceStore.getState().resetSession("parent");
    const { getByRole, container } = render(
      <TranscriptSessionProvider sessionId="parent">
        <ToolCallSummaryLine call={lifecycleCall} />
      </TranscriptSessionProvider>,
    );
    const objectButton = getByRole("button", { name: "打开林墨子代理会话" });
    const disclosureButton = getByRole("button", { name: "已向林墨子代理发送消息" });
    expect(objectButton.querySelector("svg")).not.toBeNull();
    expect(objectButton).toHaveClass("bui-subagent-object");
    expect(disclosureButton.querySelector(".bui-chevron")).not.toBeNull();
    expect(disclosureButton).toHaveTextContent("已向");
    expect(disclosureButton).toHaveTextContent("发送消息");
    expect(disclosureButton).not.toContainElement(objectButton);
    expect(objectButton.parentElement).toBe(disclosureButton.parentElement);
    fireEvent.click(disclosureButton);
    expect(disclosureButton).toHaveAttribute("aria-expanded", "true");
    fireEvent.click(objectButton);
    expect(useSessionWorkspaceStore.getState().sessions.parent?.subagent).toEqual({
      sessionId: "child-1234",
      title: "林墨子代理",
    });
    expect(container.querySelector(".bui-subagent-object")).toBe(objectButton);
    useSessionWorkspaceStore.getState().resetSession("parent");
  });

  it("falls back to a short child id when a lifecycle result has no name", () => {
    const lifecycleCall = {
      ...call,
      toolId: "subagent.lifecycle",
      inputSummary: JSON.stringify({ action: "message", childSessionId: "child-123456789", message: "Finish the task" }),
      category: "task",
    };
    expect(toolCallPresentation(lifecycleCall, "zh").name).toBe("向子代理 child-12发送消息");
  });

  it.each(workflowAliases)("localizes %s in running and completed rows", (toolId, zh, en) => {
    const workflowCall = { ...call, toolId, category: "task" };
    expect(toolCallPresentation(workflowCall, "zh").name).toBe(zh);
    expect(toolCallPresentation(workflowCall, "en").name).toBe(en);
    for (const status of ["pending", "running", "completed"] as const) {
      const current = { ...workflowCall, status };
      expect(conversationToolPresentation(current, "zh").label)
        .toBe(`${status === "completed" ? "已" : "正在"}${zh}`);
      expect(conversationToolPresentation(current, "en").label)
        .toBe(`${status === "completed" ? "Used" : "Using"} ${en}`);
    }
  });

  it.each(workflowAliases)("preserves the raw payload when displaying %s", (toolId, zh) => {
    const workflowCall = { ...call, toolId, category: "task" };
    const before = { ...workflowCall };
    const { container, getByRole } = render(<ToolCallSummaryLine call={workflowCall} />);
    expect(container.querySelector(".bui-tool-label")).toHaveTextContent(`已${zh}`);
    fireEvent.click(getByRole("button"));
    expect(Array.from(container.querySelectorAll("pre"), (node) => node.textContent))
      .toEqual([workflowCall.inputSummary, workflowCall.outputSummary]);
    expect(workflowCall).toEqual(before);
  });

  it("uses the same alias in grouped command calls and their expanded rows", () => {
    const command = { ...call, toolId: "command.manage", inputSummary: '{"action":"status"}', category: "task" };
    const { container, getByRole } = render(<ToolCallBatchSummaryLine batch={{
      toolId: command.toolId,
      calls: [command, { ...command, id: "call-2", inputSummary: '{"action":"wait"}' }],
    }} />);
    expect(container.querySelector(".bui-tool-label")).toHaveTextContent("管理命令任务");
    fireEvent.click(getByRole("button"));
    expect(Array.from(container.querySelectorAll(".bui-tool-label"), (node) => node.textContent))
      .toEqual(["管理命令任务", "已管理命令任务", "已管理命令任务"]);
  });

  it("keeps a readable fallback for unknown tools and incomplete inputs", () => {
    expect(toolCallPresentation({ ...call, toolId: "future.manage", inputSummary: "{" }).name)
      .toBe("Future manage");
    expect(toolCallPresentation({ ...call, toolId: "command.manage", inputSummary: "{" }).name)
      .toBe("管理命令任务");
  });
});

describe("per-call action titles", () => {
  it("uses the model-written title instead of the tool alias", () => {
    const titled = {
      ...call,
      toolId: "bash",
      inputSummary: JSON.stringify({ actionTitle: "Type-check client", command: "npx tsc -p tsconfig.json" }),
    };
    expect(toolCallPresentation(titled, "zh")).toMatchObject({
      name: "Type-check client",
      actionTitle: "Type-check client",
      target: "npx tsc -p tsconfig.json",
    });
    expect(conversationToolPresentation(titled, "zh").label).toBe("Type-check client");
    expect(conversationToolPresentation(titled, "en").label).toBe("Type-check client");
  });

  it("recovers a title from a truncated summary and still falls back without one", () => {
    const truncated = { ...call, toolId: "file.read", inputSummary: '{"actionTitle":"Read migration snapshot contract","path":"docs/' };
    expect(toolCallPresentation(truncated, "en").name).toBe("Read migration snapshot contract");
    expect(toolCallPresentation({ ...call, toolId: "bash", inputSummary: '{"command":"npm test"}' }, "zh").name).toBe("执行命令");
  });
});

describe("tool call display names", () => {
  it("shows merge worker file and side before expanding the read details", () => {
    const read = { ...call, toolId: "git.merge.worker.read", inputSummary: JSON.stringify({
      fileId: "ae2f7f6eb712b936", side: "source", byteOffset: 48000, expectedRevision: "rev",
    }), outputSummary: "client/package-lock.json" };
    const { container, getByRole } = render(<ToolCallSummaryLine call={read} />);
    expect(container.querySelector(".bui-tool-label")).toHaveTextContent("已读取合并文件");
    
    expect(container.querySelector(".bui-tool-target")).toBeNull();
    expect(container.querySelector("pre")).toBeNull();
    fireEvent.click(getByRole("button"));
    expect(container.querySelector(".bui-tool-target")).toHaveTextContent("client/package-lock.json · 来源分支 · 字节 48000");
    expect(container.querySelector("pre")?.textContent).toBe(read.inputSummary);
  });
  it.each([
    ["agent.discover", "查找可用工具"],
    ["webSearch", "搜索网页"],
    ["skill.load", "加载技能"],
    [call.toolId, "查看数据库连接"],
    ["mcp__custom-581863fe-d9f__list_database_connections", "查看数据库连接"],
    ["mcp.custom-581863fe-d9f.fetchCustomerOrders", "Fetch Customer Orders"],
    ["mcp.custom-581863fe-d9f.fetch_customer_orders", "Fetch customer orders"],
  ])("renders %s without its internal namespace", (toolId, name) => {
    expect(toolCallPresentation({ ...call, toolId }).name).toBe(name);
  });

  it("localizes known names and keeps a useful search target", () => {
    const result = toolCallPresentation({
      ...call, toolId: "webSearch", inputSummary: '{"query":"React 19"}',
    }, "en");
    expect(result.name).toBe("Search the web");
    expect(result.target).toBe("React 19");
    expect(toolCallPresentation(call).target).toBe("");
    expect(toolCallPresentation({ ...call, inputSummary: '{"connectionId":"internal-123"}' }).target).toBe("");
  });

  it("recovers a target from truncated JSON without displaying the JSON tail", () => {
    expect(toolCallPresentation({ ...call, inputSummary: '{"query":"SQL tables","other":' }).target).toBe("SQL tables");
  });

  it("uses aliases in the heading and details while preserving raw input and output", async () => {
    const { container, getByRole } = render(<ToolCallSummaryLine call={call} />);
    expect(container).toHaveTextContent("查看数据库连接");
    expect(container.innerHTML).not.toContain(call.toolId);
    
    expect(container.querySelector(".bui-tool-result")).toBeNull();
    fireEvent.click(getByRole("button"));
    expect(Array.from(container.querySelectorAll("pre"), (node) => node.textContent))
      .toEqual([call.inputSummary, call.outputSummary]);
    expect(container.innerHTML).not.toContain(call.toolId);
    fireEvent.click(getByRole("button"));
    await waitFor(() => expect(container.querySelector(".bui-tool-details")).toBeNull());
  });

  it("states an edit as its line counts and file instead of the runtime echo", () => {
    const edit = { ...call, toolId: "file.edit", inputSummary: JSON.stringify({
      file_path: "client/src/Button.tsx", old_string: "old", new_string: "new\nline",
    }), outputSummary: "Edited client/src/Button.tsx (1 replacement)." };
    const { container, getByRole } = render(<ToolCallSummaryLine call={edit} />);
    expect(container.querySelector(".bui-tool-copy")?.textContent).toBe("已编辑+2 -1");
    expect(container.querySelector(".bui-tool-target")).toBeNull();
    expect(container).not.toHaveTextContent("Edited client/src/Button.tsx");
    fireEvent.click(getByRole("button"));
    expect(container.querySelector(".bui-tool-target")).toHaveTextContent("client/src/Button.tsx");
    expect(container.querySelector("pre")?.textContent).toBe(edit.inputSummary);
  });

  it("states a multi edit as its file and line counts", () => {
    const edit = { ...call, toolId: "file.multi_edit", inputSummary: JSON.stringify({
      file_path: "client/src/Button.tsx",
      edits: [
        { old_string: "old", new_string: "new" },
        { old_string: "a", new_string: "b" },
      ],
    }), outputSummary: "Edited client/src/Button.tsx (2 replacements)." };
    const { container, getByRole } = render(<ToolCallSummaryLine call={edit} />);
    expect(container.querySelector(".bui-tool-copy")?.textContent).toBe("已编辑+2 -2");
    expect(container.querySelector(".bui-tool-target")).toBeNull();
    fireEvent.click(getByRole("button"));
    expect(container.querySelector(".bui-tool-target")).toHaveTextContent("client/src/Button.tsx");
  });

  it("keeps the file name of an edit the runtime truncated", () => {
    const input = JSON.stringify({
      file_path: "client/src/Button.tsx", old_string: "old".repeat(400), new_string: "new",
    });
    const edit = { ...call, toolId: "file.edit", inputSummary: input.slice(0, 1000) };
    const { container, getByRole } = render(<ToolCallSummaryLine call={edit} />);
    expect(container.querySelector(".bui-tool-copy")?.textContent).toBe("已编辑");
    fireEvent.click(getByRole("button"));
    expect(container.querySelector(".bui-tool-target")).toHaveTextContent("client/src/Button.tsx");
  });

  it("uses the same alias in the outer preview and grouped calls", () => {
    const { container, getByRole } = render(<ToolCallRoundPanel toolBlocks={[{
      type: "tool_call_group", calls: [call, { ...call, id: "call-2" }],
    }]} />);
    expect(container.querySelector(".bui-tool-label")).toHaveTextContent("查看数据库连接");
    fireEvent.click(getByRole("button"));
    expect(container.querySelector(".bui-tool-label")).toHaveTextContent("查看数据库连接");
    expect(container.innerHTML).not.toContain(call.toolId);
  });
});

describe("shell command rows", () => {
  const command = "cd /Users/developer/workspace/Synax && rm -f client/src/a.ts && git status --porcelain";
  const visible = "rm -f client/src/a.ts && git status --porcelain";
  const bash: ToolCallView = {
    ...call,
    id: "call-bash",
    toolId: "bash",
    inputSummary: JSON.stringify({ command }),
    outputSummary: "exit 0",
    category: "shell",
  };

  it("states what the command runs instead of the directory it opens in", () => {
    expect(toolCallPresentation(bash, "zh").target).toBe(visible);
    expect(toolCallPresentation(bash, "zh").fullTarget).toBe(command);
    expect(conversationToolPresentation(bash, "zh").target).toBe(visible);
  });

  it("keeps the command out of the row, even once the record is opened", () => {
    const { container } = render(<ToolCallSummaryLine call={bash} />);
    expect(container.querySelector(".bui-tool-command")).toBeNull();
    fireEvent.click(container.querySelector(".bui-tool-trigger")!);
    
    
    expect(container.querySelector(".bui-tool-command")).toBeNull();
    expect(container.querySelector(".bui-tool-target")).toBeNull();
    expect(container.querySelector(".bui-tool-command-full")).toBeNull();
    
    expect(container.querySelector(".bui-tool-shell-command")?.textContent).toContain(command);
    expect(container.querySelector(".bui-tool-shell-output")?.textContent).toBe("exit 0");
  });

  it("spells no command out in a batch row or in its opened children", () => {
    const second: ToolCallView = {
      ...bash,
      id: "call-bash-2",
      inputSummary: JSON.stringify({ command: "cd /repo && pnpm test" }),
    };
    const { container } = render(<ToolCallBatchSummaryLine batch={{ toolId: "bash", calls: [bash, second] }} />);
    expect(container.querySelector(".bui-tool-target")).toBeNull();
    fireEvent.click(container.querySelector(".bui-tool-trigger")!);
    expect(container.querySelectorAll(".bui-tool-target")).toHaveLength(0);

    const rows = container.querySelectorAll(".bui-tool-trigger");
    fireEvent.click(rows[1] ?? rows[0]);
    expect(container.querySelector(".bui-tool-target")).toBeNull();
    expect(container.querySelector(".bui-tool-command")).toBeNull();
  });

  it("opens a record in place, without claiming a shared slot", () => {
    const { container } = render(<ToolCallSummaryLine call={bash} />);
    expect(container.querySelector(".bui-tool-details")).toBeNull();
    fireEvent.click(container.querySelector(".bui-tool-trigger")!);
    expect(container.querySelector(".bui-tool-details")).not.toBeNull();
  });

  it("leaves a non-shell target that merely starts with a directory step alone", () => {
    const edit = { ...call, toolId: "file.edit", inputSummary: JSON.stringify({
      file_path: "cd /repo/a.ts", old_string: "x", new_string: "y",
    }), category: "write" };
    expect(toolCallPresentation(edit, "zh").target).toBe("cd /repo/a.ts");
    expect(toolCallPresentation(edit, "zh").fullTarget).toBeUndefined();
    const { container } = render(<ToolCallSummaryLine call={edit} />);
    expect(container.querySelector(".bui-tool-command")).toBeNull();
  });
});

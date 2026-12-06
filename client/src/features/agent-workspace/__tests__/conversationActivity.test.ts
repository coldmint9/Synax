import { describe, expect, it } from "vitest";
import { conversationActivityLiveLabel, conversationActivitySummary, conversationToolPresentation } from "../conversationActivity";
import type { ToolCallView } from "../buildInterleavedTurns";

function call(toolId: string, inputSummary = "", extra: Partial<ToolCallView> = {}): ToolCallView {
  return { id: toolId, toolId, inputSummary, outputSummary: "", status: "completed", category: "tool", duration: null, mutability: "read", ...extra };
}

describe("conversation activity presentation", () => {
  it("reads the provider spellings as their registry tool", () => {
    expect(conversationToolPresentation(call("file_read"), "en").action).toBe("read");
    expect(conversationToolPresentation(call("grep_search"), "en").action).toBe("search");
    expect(conversationToolPresentation(call("file_edit"), "en").action).toBe("edit");
    expect(conversationToolPresentation(call("file_multi_edit"), "en").action).toBe("edit");
    expect(conversationActivitySummary([call("file_read"), call("grep_search")], "en").text)
      .toBe("Read files, Searched");
  });

  it("summarizes work once per action in source order", () => {
    const calls = [call("agent.discover"), call("file.edit"), call("file.multi_edit"), call("file.read"), call("bash"), call("bash")];
    expect(conversationActivitySummary(calls, "zh").text).toBe("加载了工具编辑了多个文件读取文件运行了命令");
    expect(conversationActivitySummary(calls, "en").text).toBe("Loaded tools, Edited files, Read files, Ran commands");
  });
  it("states a shell call as terminal work instead of a bare verb", () => {
    const ran = call("bash", JSON.stringify({ command: "pnpm test" }), { category: "shell", status: "completed" });
    expect(conversationToolPresentation(ran, "en").label).toBe("Ran a command in the terminal");
    expect(conversationToolPresentation(ran, "zh").label).toBe("已在终端运行命令");
    expect(conversationToolPresentation({ ...ran, status: "running" }, "en").label)
      .toBe("Started a command in the terminal");
    expect(conversationToolPresentation({ ...ran, status: "running" }, "zh").label)
      .toBe("正在终端运行命令");
  });
  it("shows the filename and counts exact edit lines", () => {
    const presentation = conversationToolPresentation(call("file.edit", JSON.stringify({
      file_path: "src/cache.rs", old_string: "old", new_string: "one\ntwo",
    })), "zh");
    expect(presentation).toMatchObject({
      label: "已编辑", target: "src/cache.rs", displayTarget: "cache.rs", additions: 2, deletions: 1,
    });
  });
  it("counts every entry of a multi edit", () => {
    const presentation = conversationToolPresentation(call("file.multi_edit", JSON.stringify({
      file_path: "client/src/Button.tsx",
      edits: [
        { old_string: "old", new_string: "one\ntwo" },
        { old_string: "x", new_string: "y" },
      ],
    })), "zh");
    expect(presentation).toMatchObject({
      label: "已编辑", target: "client/src/Button.tsx", displayTarget: "Button.tsx", additions: 3, deletions: 2,
    });
  });
  it("names the file a write reported when the summary kept only its content", () => {
    
    const input = JSON.stringify({ content: "x".repeat(2_000), path: "docs/note.md" }).slice(0, 240);
    const presentation = conversationToolPresentation(
      call("file.write", input, { outputSummary: "Wrote 2000 bytes to docs/note.md." }),
      "zh",
    );
    expect(presentation).toMatchObject({
      label: "已编辑", target: "docs/note.md", displayTarget: "note.md", filePath: "docs/note.md",
    });
  });
  it("reads the file of an unread overwrite without its note", () => {
    const presentation = conversationToolPresentation(
      call("file.write", '{"content":"x"', {
        outputSummary: "Wrote 1 bytes to docs/note.md (overwrote content this session had not read).",
      }),
      "zh",
    );
    expect(presentation).toMatchObject({ target: "docs/note.md", filePath: "docs/note.md" });
  });
  it("does not infer diff counts from malformed edit JSON", () => {
    const presentation = conversationToolPresentation(call("file.edit", '{"file_path":'), "zh");
    expect(presentation.additions).toBe(0);
    expect(presentation.deletions).toBe(0);
  });
  it("preserves meaningful names for non-file tools even with a write category", () => {
    const presentation = conversationToolPresentation(call("media.generate", '{"prompt":"a cat"}', { category: "write" }), "zh");
    expect(presentation).toMatchObject({ label: "已生成媒体", file: false, action: "tool" });
  });
  it("uses active language for running commands and elapsed time only after completion", () => {
    expect(conversationToolPresentation(call("bash", "npm test", { status: "running", duration: "2s" }), "zh").label).toBe("正在终端运行命令");
    expect(conversationToolPresentation(call("bash", "npm test", { duration: "36s" }), "zh").label).toBe("已在 36s 内运行");
  });
  it("uses a model-written title as the row heading and live label", () => {
    const titled = call("bash", JSON.stringify({ actionTitle: "Wizard dry-run with fresh v3 root", command: "cargo test" }));
    expect(conversationToolPresentation(titled, "zh").label).toBe("Wizard dry-run with fresh v3 root");
    expect(conversationToolPresentation({ ...titled, status: "running", duration: "2s" }, "zh").label)
      .toBe("Wizard dry-run with fresh v3 root");
    expect(conversationToolPresentation({ ...titled, duration: "36s" }, "zh").label)
      .toBe("Wizard dry-run with fresh v3 root");
    expect(conversationActivityLiveLabel([{ ...titled, status: "running" }], "zh"))
      .toBe("Wizard dry-run with fresh v3 root");
  });
  it("distinguishes merge read files, sides and byte pages in collapsed rows", () => {
    const read = call("git.merge.worker.read", JSON.stringify({ fileId: "ae2f7f6eb712b936", side: "target" }), {
      outputSummary: "src/app.ts", category: "read",
    });
    expect(conversationToolPresentation(read, "zh")).toMatchObject({
      label: "已读取合并文件", target: "src/app.ts · 目标分支", filePath: null,
    });
    const page = { ...read, inputSummary: JSON.stringify({ fileId: "ae2f7f6eb712b936", side: "source", byteOffset: 48000 }),
      outputSummary: "package-lock.json" };
    expect(conversationToolPresentation(page, "zh").target).toBe("package-lock.json · 来源分支 · 字节 48000");
    expect(conversationToolPresentation(page, "en").target).toBe("package-lock.json · source · byte 48000");
  });
  it("shows side and page for historical/running merge reads without treating errors as paths", () => {
    const read = call("git.merge.worker.read", JSON.stringify({ fileId: "ae2f7f6eb712b936", side: "base", offset: 24000 }), {
      outputSummary: "conflict content read",
    });
    expect(conversationToolPresentation(read, "zh").target).toBe("ae2f7f6e · 基线 · 起点 24000");
    expect(conversationToolPresentation({ ...read, status: "failed", outputSummary: "File not found in this merge request." }, "zh").target)
      .toBe("ae2f7f6e · 基线 · 起点 24000");
    expect(conversationActivityLiveLabel([{ ...read, status: "running" }], "zh")).toBe("正在读取合并文件");
    expect(conversationActivityLiveLabel([call("git.merge.worker.finalize", "{}", { status: "running" })], "zh"))
      .toBe("正在应用合并结果");
  });
  it("maps running calls to human-readable events without exposing raw input", () => {
    expect(conversationActivityLiveLabel([call("bash", "rm -rf production", { status: "running" })], "zh")).toBe("正在执行命令");
    expect(conversationActivityLiveLabel([call("rg", "secret-token", {
      status: "running",
      execution: { phase: "executing_tool", files: 42 },
    })], "zh")).toBe("正在搜索代码 · 已扫描 42 个文件");
    expect(conversationActivityLiveLabel([call("bash", "npm test", {
      status: "running",
      execution: { phase: "queued_resources", resource: "command" },
    })], "zh")).toBe("正在准备命令执行");
    expect(conversationActivityLiveLabel([call("bash", "npm test", {
      status: "running",
      execution: { phase: "generating" },
    })], "zh")).toBe("正在整理结果");
    expect(conversationActivityLiveLabel([
      call("bash", "npm test", { status: "running" }),
      call("rg", "TODO", { status: "running" }),
    ], "zh")).toBe("正在并行处理 2 个任务");
    
    expect(conversationActivityLiveLabel([
      call("bash", JSON.stringify({ actionTitle: "Run the client suite", command: "npx vitest" }), { status: "running" }),
      call("bash", JSON.stringify({ actionTitle: "Type-check the client", command: "npx tsc" }), { status: "running" }),
    ], "zh")).toBe("Type-check the client");
    expect(conversationActivityLiveLabel([], "zh")).toBe("正在分析任务");
  });
});

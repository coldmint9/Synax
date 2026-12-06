import { fireEvent, render, waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { ToolCallSummaryLine } from "../ToolCallSummaryLine";
import { ToolOutputDetails } from "../ToolOutputDetails";

describe("ToolOutputDetails", () => {
  it("renders a read as its path, its text, and its range", () => {
    const { container } = render(
      <ToolOutputDetails
        card={{ kind: "read", headline: "src/a.ts", text: "const a = 1;", note: "lines 3–3" }}
      />,
    );

    expect(container.querySelector(".bui-tool-shell")).toHaveAttribute("data-variant", "read");
    expect(container.querySelector(".bui-tool-shell-command")).toHaveTextContent("src/a.ts");
    expect(container.querySelector(".bui-tool-shell-output")).toHaveTextContent("const a = 1;");
    expect(container.querySelector(".bui-tool-shell-note")).toHaveTextContent("lines 3–3");
    
    expect(container.querySelector(".bui-tool-detail-label")).toBeNull();
    expect(container.textContent).not.toContain('{"');
  });

  it("leads a search with the command it ran", () => {
    const { container } = render(
      <ToolOutputDetails
        card={{
          kind: "search",
          headline: 'rg -n "card" client/src',
          text: "src/a.ts:4: const card = 1;",
          note: "1 matches · 12 files scanned",
        }}
      />,
    );

    const band = container.querySelector(".bui-tool-shell-command");
    expect(band).toHaveTextContent('$ rg -n "card" client/src');
    expect(container.querySelector(".bui-tool-shell-output")).toHaveTextContent(
      "src/a.ts:4: const card = 1;",
    );
  });

  it("renders a head without a prompt for paths", () => {
    const { container } = render(
      <ToolOutputDetails card={{ kind: "glob", headline: "src/**/*.ts", text: "", note: null }} />,
    );

    expect(container.querySelector(".bui-tool-shell-prompt")).toBeNull();
    expect(container.querySelector(".bui-tool-shell-output")).toBeNull();
    expect(container.querySelector(".bui-tool-shell-note")).toBeNull();
  });
});

describe("a read row", () => {
  it("opens into the content it returned, not its payload", () => {
    const { container } = render(
      <ToolCallSummaryLine
        call={{
          id: "tc_read",
          toolId: "file.read",
          inputSummary: '{"path":"src/a.ts"}',
          outputSummary: "Read 24 bytes from src/a.ts.",
          outputRef: {
            result: { path: "src/a.ts", content: "const a = 1;\nconst b = 2;" },
          },
          status: "completed",
          category: "read",
          duration: null,
          mutability: "read",
        }}
      />,
    );

    fireEvent.click(container.querySelector(".bui-tool-trigger")!);

    expect(container.querySelector(".bui-tool-shell-command")).toHaveTextContent("src/a.ts");
    expect(container.querySelector(".bui-tool-shell-output")).toHaveTextContent("const b = 2;");
    expect(container.textContent).not.toContain('"path"');
  });
});

describe("highlighted read bodies", () => {
  it("tokenizes the body with the file's own language", async () => {
    const { container } = render(
      <ToolOutputDetails
        card={{
          kind: "read",
          headline: "src/a.ts",
          path: "src/a.ts",
          text: "const a: number = 1;",
          note: null,
        }}
      />,
    );

    const body = container.querySelector(".bui-tool-shell-output");
    expect(body).toHaveTextContent("const a: number = 1;");
    await waitFor(() =>
      expect(container.querySelector('.bui-tool-shell-output[data-highlight="true"]')).not.toBeNull(),
    );
    expect(container.querySelector(".bui-tool-shell-output .line")).not.toBeNull();
    expect(container.querySelector(".bui-tool-shell-output")).toHaveTextContent(
      "const a: number = 1;",
    );
  });

  it("leaves a plain-text body unhighlighted", () => {
    const { container } = render(
      <ToolOutputDetails
        card={{ kind: "read", headline: "notes.txt", path: "notes.txt", text: "plain words", note: null }}
      />,
    );

    expect(container.querySelector(".bui-tool-shell-output")).toHaveTextContent("plain words");
    expect(container.querySelector('.bui-tool-shell-output[data-highlight="true"]')).toBeNull();
  });
});

describe("the provider spelling a run records", () => {
  it("opens a file_read row into the file's content card", () => {
    const { container } = render(
      <ToolCallSummaryLine
        call={{
          id: "tc_read",
          toolId: "file_read",
          inputSummary: '{"path":"client/src/shared/lib/theme/runtime.ts","actionTitle":"读取主题运行时"}',
          outputSummary: "Read 10311 bytes at offset 0 of 10311 from client/src/shared/lib/theme/runtime.ts.",
          outputRef: {
            result: {
              path: "client/src/shared/lib/theme/runtime.ts",
              content: "export const theme = 1;",
            },
          },
          status: "completed",
          category: "read",
          duration: null,
          mutability: "read",
        }}
      />,
    );

    fireEvent.click(container.querySelector(".bui-tool-trigger")!);

    expect(container.textContent).not.toContain("输入");
    expect(container.querySelector(".bui-tool-shell-command")).toHaveTextContent(
      "client/src/shared/lib/theme/runtime.ts",
    );
    expect(container.querySelector(".bui-tool-shell-output")).toHaveTextContent(
      "export const theme = 1;",
    );
  });
});

describe("a code-mode row", () => {
  it("shows the program highlighted and its result as text", () => {
    const { container } = render(
      <ToolCallSummaryLine
        call={{
          id: "tc_code",
          toolId: "agent.execute",
          inputSummary: JSON.stringify({ code: "const a = 1;\nreturn { a };", actionTitle: "查找规则" }),
          outputSummary: "Code Mode completed; 1 nested calls; 12ms",
          outputRef: {
            result: { status: "completed", stdout: "", value: { a: 1 }, nestedCalls: [{ toolId: "rg" }] },
          },
          status: "completed",
          category: "read",
          duration: null,
          mutability: "read",
        }}
      />,
    );

    fireEvent.click(container.querySelector(".bui-tool-trigger")!);

    expect(container.textContent).not.toContain("输入");
    expect(container.querySelector(".bui-tool-shell-command")).toBeNull();
    expect(container.textContent).toContain("const a = 1;");
    expect(container.querySelector('.bui-tool-shell-output[data-band="result"]')).toHaveTextContent(
      '"a": 1',
    );
    expect(container.querySelector(".bui-tool-shell-note")).toHaveTextContent("1 次内部调用");
  });
});

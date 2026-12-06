import { describe, expect, it } from "vitest";
import { keepsToolOutputRef, searchCommand, toolOutputCard } from "../toolOutputView";
import type { ToolCallView } from "../buildInterleavedTurns";

function call(over: Partial<ToolCallView>): ToolCallView {
  return {
    id: "tc_1",
    toolId: "file.read",
    inputSummary: "",
    outputSummary: "",
    status: "completed",
    category: "read",
    duration: null,
    mutability: "read",
    ...over,
  };
}

describe("toolOutputCard", () => {
  it("states a read as its file and the text it returned", () => {
    const card = toolOutputCard(
      call({
        inputSummary: '{"path":"src/a.ts"}',
        outputRef: {
          result: {
            path: "src/a.ts",
            content: "first line\nsecond line",
            startLine: 3,
            endLine: 4,
          },
        },
      }),
      "en",
      "a.ts",
    );

    expect(card).toMatchObject({
      kind: "read",
      headline: "src/a.ts",
      text: "first line\nsecond line",
    });
    expect(card?.note).toBe("lines 3–4");
  });

  it("unwraps the RPC envelope the result may arrive in", () => {
    const card = toolOutputCard(
      call({
        outputRef: {
          result: { path: "docs/readme.md", content: "# Title" },
          displaySummary: "Read 7 bytes from docs/readme.md.",
          artifacts: [],
        },
      }),
      "en",
      "",
    );

    expect(card).toMatchObject({ headline: "docs/readme.md", text: "# Title" });
  });

  it("states a search as the command it ran and one line per hit", () => {
    const card = toolOutputCard(
      call({
        toolId: "grep.search",
        category: "search",
        inputSummary: '{"query":"toolOutput","path":"client/src"}',
        outputRef: {
          result: {
            query: "toolOutput",
            hits: [
              { path: "src/b.ts", line: 9, preview: "const card = 1;" },
              { path: "src/a.ts", line: 4, preview: "toolOutput(" },
            ],
            scannedFiles: 12,
          },
        },
      }),
      "en",
      "",
    );

    expect(card?.headline).toBe('rg -n "toolOutput" client/src');
    expect(card?.text).toBe("src/b.ts:9: const card = 1;\nsrc/a.ts:4: toolOutput(");
    expect(card?.note).toBe("2 matches · 12 files scanned");
  });

  it("rebuilds the command from a truncated input summary", () => {
    const card = toolOutputCard(
      call({
        toolId: "rg",
        inputSummary: '{"query":"foo","path":"src","contextLines":2,"padding":"truncated…',
        outputRef: null,
        outputSummary: "Found 2 matches for \"foo\".",
      }),
      "en",
      "foo",
    );

    expect(card?.headline).toBe('rg -n "foo" -C 2 src');
  });

  it("falls back to the runtime summary when the content is gone", () => {
    const card = toolOutputCard(
      call({ outputRef: null, outputSummary: "Read 4316 bytes at offset 0 of 4316 from a.ts" }),
      "en",
      "a.ts",
    );

    expect(card).toMatchObject({
      kind: "read",
      headline: "a.ts",
      text: "Read 4316 bytes at offset 0 of 4316 from a.ts",
    });
  });

  it("never prints a serialized payload as a body", () => {
    const card = toolOutputCard(
      call({ outputRef: null, outputSummary: '{"content":"…","truncated":true}' }),
      "en",
      "a.ts",
    );

    expect(card?.text).toBe("");
  });

  it("lists the files a glob matched", () => {
    const card = toolOutputCard(
      call({
        toolId: "file.glob",
        inputSummary: '{"pattern":"src/**/*.ts"}',
        outputRef: { result: { pattern: "src/**/*.ts", files: ["src/a.ts", "src/b.ts"] } },
      }),
      "en",
      "",
    );

    expect(card).toMatchObject({
      kind: "glob",
      headline: "src/**/*.ts",
      text: "src/a.ts\nsrc/b.ts",
    });
    expect(card?.note).toBe("2 files");
  });

  it("leaves every other tool on the generic branch", () => {
    expect(
      toolOutputCard(call({ toolId: "file.edit", category: "write" }), "en", "a.ts"),
    ).toBeNull();
    expect(toolOutputCard(call({ toolId: "webSearch" }), "en", "")).toBeNull();
  });
});

describe("searchCommand", () => {
  it("prints only what the call carried", () => {
    expect(searchCommand('{"query":"a b"}')).toBe('rg -n "a b"');
    expect(searchCommand('{"query":"x","filePattern":"*.ts","path":"."}')).toBe(
      'rg -n "x" -g "*.ts"',
    );
  });

  it("returns nothing when the query cannot be read", () => {
    expect(searchCommand("not json at all")).toBe("");
  });
});

describe("the ids the loop actually records", () => {
  it("treats the provider spelling as the same tool", () => {
    expect(keepsToolOutputRef("file_read")).toBe(true);
    const card = toolOutputCard(
      call({
        toolId: "file_read",
        outputRef: { result: { path: "src/a.ts", content: "const a = 1;", startLine: 1, endLine: 1 } },
      }),
      "en",
      "a.ts",
    );
    expect(card).toMatchObject({ kind: "read", headline: "src/a.ts", text: "const a = 1;" });
  });

  it("reads a hit list whose only surviving copy is the serialized summary", () => {
    const summary = JSON.stringify({
      query: "foo",
      hits: [{ path: "src/a.ts", line: 4, preview: "foo(" }],
      scannedFiles: 12,
    });
    const card = toolOutputCard(
      call({ toolId: "rg", category: "read", inputSummary: '{"query":"foo"}', outputRef: null, outputSummary: summary }),
      "en",
      "",
    );

    expect(card?.headline).toBe('rg -n "foo"');
    expect(card?.text).toBe("src/a.ts:4: foo(");
    expect(card?.note).toBe("1 matches · 12 files scanned");
  });
});

describe("content recognised by shape", () => {
  it("cards a read tool from another server by the text it returned", () => {
    const card = toolOutputCard(
      call({
        toolId: "mcp.code-knowledge.read_project_file",
        category: "read",
        outputRef: { result: { path: "src/a.ts", content: "export const a = 1;" } },
      }),
      "en",
      "a.ts",
    );

    expect(card).toMatchObject({ kind: "read", headline: "src/a.ts", text: "export const a = 1;" });
  });

  it("leaves a result that carries no content on the generic branch", () => {
    expect(
      toolOutputCard(
        call({ toolId: "file.write", category: "write", outputRef: { result: { path: "src/a.ts", bytes: 12 } } }),
        "en",
        "a.ts",
      ),
    ).toBeNull();
  });
});

describe("a code-mode program", () => {
  const program = 'const a = await tools.call("rg", { query: "x" });\nreturn { a };';
  const result = {
    result: {
      status: "completed",
      stdout: "",
      truncated: false,
      value: { a: [] },
      nestedCalls: [{ toolId: "rg", status: "completed" }, { toolId: "rg", status: "completed" }],
    },
  };

  it("leads with the program and states what it returned", () => {
    const card = toolOutputCard(
      call({ toolId: "agent.execute", inputSummary: JSON.stringify({ code: program }), outputRef: result }),
      "en",
      "",
    );

    expect(card).toMatchObject({ kind: "code", path: "program.js", text: program });
    expect(card?.output).toBe('{\n  "a": []\n}');
    expect(card?.note).toBe("2 nested calls");
  });

  it("prefers what the program printed", () => {
    const card = toolOutputCard(
      call({
        toolId: "code.run",
        inputSummary: JSON.stringify({ code: "console.log('hi')" }),
        outputRef: { result: { ...result.result, stdout: "hi\n" } },
      }),
      "en",
      "",
    );
    expect(card?.output).toBe("hi\n");
  });

  it("cards a program recorded under another id", () => {
    const card = toolOutputCard(
      call({ toolId: "some.future_code_tool", inputSummary: JSON.stringify({ code: "return 1;" }), outputRef: result }),
      "en",
      "",
    );
    expect(card?.kind).toBe("code");
  });
});

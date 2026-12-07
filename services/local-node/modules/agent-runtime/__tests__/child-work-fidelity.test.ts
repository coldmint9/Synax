








import { describe, expect, it } from "vitest";
import { assertChildToolSetNotEmpty } from "../native-step-context.js";
import { mapChildToResult, type SubagentSpec } from "../subagent-orchestrator.js";
import type { AgentSession } from "../contracts.js";


const ARTIFACT = `<｜｜DSML｜｜ calls>
<｜｜DSML｜｜ invoke name="file_read">
<｜｜DSML｜｜ parameter name="path" string="true">vitest.config.ts</｜｜DSML｜｜ parameter>
</｜｜DSML｜｜ invoke>
</｜｜DSML｜｜ calls>`;

const spec: SubagentSpec = {
  profileId: "subagent",
  prompt: "Build the package skeleton.",
  nodeId: null,
  thinkingMode: "standard",
  label: "P0 package",
};

function depsFor(child: Partial<AgentSession> | null) {
  return {
    store: {
      tryGetSession: () => child,
      listRuns: () => [],
    },
  } as unknown as Parameters<typeof mapChildToResult>[3];
}

describe("a child cannot report work it never did", () => {
  describe("tool-less child sessions", () => {
    it("refuses the model call and names the blocking reason", () => {
      expect(() =>
        assertChildToolSetNotEmpty({ id: "c1", parentSessionId: "p1" }, [], () =>
          "The controlling session is not running; execution is suspended.",
        ),
      ).toThrow(/no usable tool.*execution is suspended/s);
    });

    it("treats the wrong-name reporter as no capability", () => {
      expect(() =>
        assertChildToolSetNotEmpty(
          { id: "c1", parentSessionId: "p1" },
          [{ runtimeName: "tools.invalid" }],
          () => "nothing mounted",
        ),
      ).toThrow(/no usable tool/);
    });

    it("keeps a child that has at least one real capability", () => {
      expect(() =>
        assertChildToolSetNotEmpty(
          { id: "c1", parentSessionId: "p1" },
          [{ runtimeName: "file.read" }],
          () => "unused",
        ),
      ).not.toThrow();
    });

    it("leaves a primary session to its own failure mode", () => {
      expect(() =>
        assertChildToolSetNotEmpty({ id: "p1", parentSessionId: null }, [], () => "unused"),
      ).not.toThrow();
    });
  });

  describe("delegated child settlement", () => {
    it("reports a tool-call text answer as failed, never as delivered", () => {
      const result = mapChildToResult(
        "c1",
        spec,
        false,
        depsFor({ id: "c1", status: "completed", resultSummary: ARTIFACT }),
      );
      expect(result).toMatchObject({
        status: "failed",
        summary: null,
        error: expect.stringContaining("tool-call text artifact (dsml)"),
      });
    });

    it("still delivers a genuine answer", () => {
      const result = mapChildToResult(
        "c1",
        spec,
        false,
        depsFor({
          id: "c1",
          status: "completed",
          resultSummary: "Done: packages/memory exists and its boundary test passes.",
        }),
      );
      expect(result).toMatchObject({ status: "completed", error: null });
    });

    it("preserves the interrupted status of an unfinished child", () => {
      const result = mapChildToResult(
        "c1",
        spec,
        false,
        depsFor({ id: "c1", status: "interrupted", resultSummary: null }),
      );
      expect(result).toMatchObject({ status: "interrupted" });
      expect(result.error).toContain("interrupted");
    });
  });
});

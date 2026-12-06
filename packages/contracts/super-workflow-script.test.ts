import { describe, expect, it } from "vitest";
import { compileSuperWorkflowScript } from "./super-workflow-script.js";

function compileRefusal(script: string) {
  const compiled = compileSuperWorkflowScript(script);
  if (compiled.ok)
    throw new Error(`Expected the script to be refused: ${script}`);
  return compiled;
}

const SAMPLE = `
workflow("Patch login")
stage("build", { title: "Build" })
task("impl", {
  title: "Implement the patch",
  type: "implement",
  objective: "Patch login",
  deliverable: "Working login",
  acceptance: ["tests pass"],
  scope: ["src/login.ts"],
  stage: "build",
  produces: [{ id: "patch", kind: "summary", title: "Patch" }],
})
map("edit", {
  items: ["src/a.ts", "src/b.ts"],
  title: "Edit {{item}}",
  scope: ["{{item}}"],
  requires: ["impl"],
  stage: "build",
})
join("all", { title: "Join edits", requires: ["edit"], stage: "build" })
`;

describe("compileSuperWorkflowScript", () => {
  it("compiles a constrained script into workflow nodes and stages", () => {
    const compiled = compileSuperWorkflowScript(SAMPLE);
    expect(compiled.ok).toBe(true);
    if (!compiled.ok) return;
    expect(compiled.title).toBe("Patch login");
    expect(compiled.stages).toEqual([
      { id: "build", title: "Build", nodeIds: [] },
    ]);
    expect(compiled.nodes.map((node) => node.id)).toEqual(["impl", "edit", "all"]);
    expect(compiled.nodes[0]?.produces).toEqual([
      { id: "patch", kind: "summary", title: "Patch" },
    ]);
    expect(compiled.nodes[1]?.kind).toBe("map");
    expect(compiled.nodes[1]?.map?.items).toEqual(["src/a.ts", "src/b.ts"]);
    expect(compiled.nodes[2]?.kind).toBe("join");
    expect(compiled.nodes[2]?.requires).toEqual(["edit"]);
  });

  it("refuses executable JavaScript instead of evaluating it", () => {
    expect(compileSuperWorkflowScript(`import fs from "fs"`).ok).toBe(false);
    expect(compileRefusal(`import fs from "fs"`).code).toBe("SCRIPT_UNSUPPORTED");
    expect(compileRefusal(`task("a", { title: Date.now() })`).code).toBe(
      "SCRIPT_UNSUPPORTED",
    );
    expect(compileRefusal(`task("a", { title: "x" + "y" })`).code).toBe(
      "SCRIPT_UNSUPPORTED",
    );
    
    expect(compileRefusal(`eval("task()")`).code).toBe("SCRIPT_UNSUPPORTED");
    expect(compileSuperWorkflowScript("").ok).toBe(false);
  });

  it("requires map items and repeat caps", () => {
    expect(compileRefusal(`map("fan", { title: "Fan" })`).message).toMatch(/items/);
    expect(compileRefusal(`repeat("try", { title: "Try" })`).message).toMatch(
      /maxRounds/,
    );
    const compiled = compileSuperWorkflowScript(
      `repeat("try", { title: "Try", maxRounds: 3, untilArtifact: "ok" })`,
    );
    expect(compiled.ok).toBe(true);
    if (!compiled.ok) return;
    expect(compiled.nodes[0]?.repeat).toEqual({
      maxRounds: 3,
      untilArtifact: "ok",
    });
    const aligned = compileSuperWorkflowScript(
      `repeat("hunt", { title: "Hunt", maxRounds: 20, untilArtifact: "ok" })`,
    );
    expect(aligned.ok).toBe(true);
    if (!aligned.ok) return;
    expect(aligned.nodes[0]?.repeat?.maxRounds).toBe(20);
    expect(compileRefusal(`repeat("hunt", { title: "Hunt", maxRounds: 21, untilArtifact: "ok" })`).message).toMatch(/1 to 20/);
  });
});

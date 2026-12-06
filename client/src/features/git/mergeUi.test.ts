import { describe, it, expect } from "vitest";
import { canFinalize } from "./mergeUi";
import type { MergeRequest } from "../../../../services/local-node/modules/git-mr/contracts";

describe("local MR decisions", () => {
  it("gates finalize on a ready candidate with a completed tree", () => {
    const mr = { status: "ready", candidateTree: "tree-new" } as MergeRequest;
    expect(canFinalize(mr)).toBe(true);
    expect(canFinalize({ ...mr, candidateTree: undefined })).toBe(false);
    expect(canFinalize({ ...mr, status: "conflicted" })).toBe(false);
    expect(canFinalize({ ...mr, status: "applying" })).toBe(false);
  });
});

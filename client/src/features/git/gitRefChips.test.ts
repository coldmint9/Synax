import { describe, expect, it } from "vitest";
import { LANE_PALETTE } from "./GitHistoryTree";
import {
  classifyGitRef,
  contrastInk,
  gitRefLabel,
  relativeLuminance,
} from "./gitRefChips";

describe("git ref chips", () => {
  it("classifies refs from the ref string alone", () => {
    expect(classifyGitRef("HEAD")).toBe("head");
    expect(classifyGitRef("refs/HEAD")).toBe("head");
    expect(classifyGitRef("refs/heads/main")).toBe("local");
    expect(classifyGitRef("main")).toBe("local");
    expect(classifyGitRef("feature/git-history-layout")).toBe("local");
    expect(classifyGitRef("refs/remotes/origin/feat")).toBe("remote");
    expect(classifyGitRef("origin/feat")).toBe("remote");
    expect(classifyGitRef("refs/tags/v1")).toBe("tag");
    expect(classifyGitRef("tags/v1")).toBe("tag");
  });

  it("strips git ref prefixes for display", () => {
    expect(gitRefLabel("refs/heads/main")).toBe("main");
    expect(gitRefLabel("refs/remotes/origin/feat")).toBe("origin/feat");
    expect(gitRefLabel("refs/tags/v1")).toBe("v1");
    expect(gitRefLabel("origin/feat")).toBe("origin/feat");
  });

  it("picks white or near-black ink so every lane color stays high contrast", () => {
    for (const color of LANE_PALETTE) {
      const ink = contrastInk(color);
      expect(["#fff", "#111827"]).toContain(ink);
      const fill = relativeLuminance(color);
      const inkLum = relativeLuminance(ink);
      const lighter = Math.max(fill, inkLum);
      const darker = Math.min(fill, inkLum);
      const ratio = (lighter + 0.05) / (darker + 0.05);
      expect(ratio, `${color} on ${ink}`).toBeGreaterThanOrEqual(3);
    }
    expect(contrastInk("#E6A700")).toBe("#111827");
    expect(contrastInk("#2E6BFF")).toBe("#fff");
  });
});

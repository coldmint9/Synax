import { describe, expect, it } from "vitest";
import { summarizeToolOutput } from "./tool-input-summary.js";

describe("summarizeToolOutput", () => {
  it("prefers stdout and stderr over a bash display summary", () => {
    expect(
      summarizeToolOutput({
        displaySummary: "bash (exit 0): npm run lint",
        result: { stdout: "lint ok\n", stderr: "", exitCode: 0 },
      }),
    ).toBe("lint ok\n");
    expect(summarizeToolOutput({ displaySummary: "Wrote 3 files" })).toBe("Wrote 3 files");
  });
});

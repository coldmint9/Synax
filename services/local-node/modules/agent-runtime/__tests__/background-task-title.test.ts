import { describe, expect, it } from "vitest";
import { backgroundTaskTitle } from "../background-task-title.js";

describe("backgroundTaskTitle", () => {
  it("names the service, not the directory change before it", () => {
    expect(
      backgroundTaskTitle("cd /Users/developer/workspace/app && npm run dev"),
    ).toBe("npm run dev");
  });

  it("drops environment assignments and wrappers from the title", () => {
    expect(backgroundTaskTitle("PORT=5173 npm run dev")).toBe("npm run dev");
    expect(backgroundTaskTitle("env NODE_ENV=production node server.js")).toBe(
      "node server.js",
    );
  });

  it("keeps the first real statement of a chained command", () => {
    expect(
      backgroundTaskTitle("cd /work && npm install && npm run dev"),
    ).toBe("npm install");
    expect(backgroundTaskTitle("npm run dev | tee dev.log")).toBe("npm run dev");
  });

  it("collapses whitespace and truncates a very long command", () => {
    expect(backgroundTaskTitle("  npm   run   dev  ")).toBe("npm run dev");
    const long = `node ${"a".repeat(120)}`;
    const title = backgroundTaskTitle(long);
    expect(Array.from(title)).toHaveLength(64);
    expect(title.endsWith("…")).toBe(true);
  });

  it("keeps a single directory change as the fallback", () => {
    expect(backgroundTaskTitle("cd /work/app")).toBe("cd /work/app");
    expect(backgroundTaskTitle("   ")).toBe("background task");
  });
});

import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { CommitFileDiff } from "./commitDiff";
import { GitCommitDiffViewer } from "./GitCommitDiffViewer";
import { DIFF_FILE_HEAD_HEIGHT, DIFF_LINE_HEIGHT } from "./diffVirtualModel";

function hugeFile(path: string, lines: number): CommitFileDiff {
  return {
    path,
    status: "M",
    additions: lines,
    deletions: 0,
    binary: false,
    lines: Array.from({ length: lines }, (_, index) => ({
      kind: "add" as const,
      text: `added-${index}`,
      newLine: index + 1,
    })),
  };
}

describe("virtual commit diffs", () => {
  it("keeps a multi-thousand-line patch in a bounded window and reveals later lines on scroll", async () => {
    render(
      <GitCommitDiffViewer
        embedded
        files={[hugeFile("generated.ts", 5000)]}
      />,
    );

    const viewport = screen.getByLabelText("全部文件差异");
    expect(screen.getByText("added-0")).toBeInTheDocument();
    expect(screen.queryByText("仅显示前 3000 行，共 5000 行")).toBeNull();
    expect(viewport.querySelectorAll(".git-diff-line").length).toBeLessThan(80);
    expect(screen.queryByText("added-4000")).toBeNull();

    viewport.scrollTop = DIFF_FILE_HEAD_HEIGHT + 4000 * DIFF_LINE_HEIGHT;
    fireEvent.scroll(viewport);
    expect(await screen.findByText("added-4000")).toBeInTheDocument();
    expect(screen.queryByText("added-0")).toBeNull();
    expect(viewport.querySelectorAll(".git-diff-line").length).toBeLessThan(80);
    expect(within(viewport).getByRole("button", { name: "折叠 generated.ts" })).toBeInTheDocument();
  });
});

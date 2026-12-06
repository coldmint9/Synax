import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { ComponentProps } from "react";
import {
  GitOperationPanel,
  describeConflicts,
  sharedDirectory,
} from "./GitOperationPanel";

const runtime = "services/local-node/modules/agent-runtime";
const conflicts = [
  `${runtime}/__tests__/checkpoint-builder.test.ts`,
  `${runtime}/checkpoint-builder.ts`,
  `${runtime}/manual-context-compaction.ts`,
];

function setup(
  overrides: Partial<ComponentProps<typeof GitOperationPanel>> = {},
) {
  const props = {
    operation: "merge" as const,
    conflicts,
    onOpenConflict: vi.fn(),
    onContinue: vi.fn(),
    onAbort: vi.fn(),
    ...overrides,
  };
  const view = render(<GitOperationPanel {...props} />);
  return { ...props, rerender: view.rerender };
}

describe("conflict path grouping", () => {
  it("prints the shared directory once and keeps nested folders on their row", () => {
    expect(describeConflicts(conflicts)).toEqual({
      directory: runtime,
      entries: [
        {
          path: conflicts[0],
          directory: "__tests__/",
          name: "checkpoint-builder.test.ts",
        },
        { path: conflicts[1], directory: "", name: "checkpoint-builder.ts" },
        {
          path: conflicts[2],
          directory: "",
          name: "manual-context-compaction.ts",
        },
      ],
    });
  });

  it("falls back to whole repository-relative paths when nothing is shared", () => {
    expect(sharedDirectory(["README.md", "src/app.ts"])).toBe("");
    expect(describeConflicts(["README.md", "src/app.ts"])).toEqual({
      directory: "",
      entries: [
        { path: "README.md", directory: "", name: "README.md" },
        { path: "src/app.ts", directory: "src/", name: "app.ts" },
      ],
    });
  });
});

describe("Git operation panel", () => {
  it("names the operation, lists each conflict once and blocks continue", () => {
    setup();
    expect(screen.getByText("合并未完成")).toBeInTheDocument();
    
    expect(screen.getAllByText(runtime)).toHaveLength(1);
    expect(screen.getAllByRole("button", { name: /解决冲突/ })).toHaveLength(3);
    expect(screen.getByText("还有 3 个冲突待解决")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "继续合并" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "中止合并" })).toBeEnabled();
  });

  it("enables continue once no conflict is left", () => {
    const { rerender, onContinue } = setup();
    expect(screen.getByRole("button", { name: "继续合并" })).toBeDisabled();

    rerender(
      <GitOperationPanel
        operation="merge"
        conflicts={[]}
        onOpenConflict={vi.fn()}
        onContinue={onContinue}
        onAbort={vi.fn()}
      />,
    );
    expect(screen.queryByText(/个冲突待解决/)).toBeNull();
    const resume = screen.getByRole("button", { name: "继续合并" });
    expect(resume).toBeEnabled();
    fireEvent.click(resume);
    expect(onContinue).toHaveBeenCalledTimes(1);
  });

  it("opens the conflict for the clicked row and keeps git output collapsed", () => {
    const { onOpenConflict } = setup({
      output: "CONFLICT (content): Merge conflict in checkpoint-builder.ts",
    });
    expect(screen.queryByText(/CONFLICT \(content\)/)).toBeNull();

    const outputToggle = screen.getByRole("button", { name: "查看输出" });
    expect(outputToggle).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(outputToggle);
    expect(
      screen.getByText(/CONFLICT \(content\): Merge conflict/),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "收起输出" })).toHaveAttribute(
      "aria-expanded",
      "true",
    );

    fireEvent.click(
      screen.getByRole("button", { name: "解决冲突 checkpoint-builder.ts" }),
    );
    expect(onOpenConflict).toHaveBeenCalledWith(conflicts[1]);
  });

  it("labels other interrupted operations with their own verb", () => {
    setup({ operation: "rebase" });
    expect(screen.getByText("变基未完成")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "继续变基" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "中止变基" })).toBeEnabled();
  });
});

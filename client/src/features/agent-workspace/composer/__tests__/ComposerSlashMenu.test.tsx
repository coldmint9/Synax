import { createRef } from "react";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { ComposerSlashMenu, type SlashMenuRow } from "../ComposerSlashMenu";

const rows: SlashMenuRow[] = [
  {
    id: "compact",
    title: "压缩上下文",
    description: "压缩当前会话的上下文",
    icon: "compact",
    disabledReason: "当前任务结束后可用",
  },
  {
    id: "file",
    title: "项目文件",
    description: "引用项目文件",
    icon: "file",
  },
];

function renderMenu(overrides: Partial<Parameters<typeof ComposerSlashMenu>[0]> = {}) {
  const onSelect = vi.fn();
  const onHover = vi.fn();
  const view = render(
    <ComposerSlashMenu
      listId="slash"
      rows={rows}
      activeIndex={0}
      loading={false}
      emptyLabel="没有匹配项"
      ariaLabel="斜杠命令"
      style={{}}
      menuRef={createRef<HTMLDivElement>()}
      onHover={onHover}
      onSelect={onSelect}
      {...overrides}
    />,
  );
  return { ...view, onSelect, onHover };
}

describe("ComposerSlashMenu", () => {
  it("renders one row per command and appends the disabled reason", () => {
    renderMenu();
    const options = screen.getAllByRole("option");
    expect(options).toHaveLength(2);
    expect(options[0]).toHaveAttribute("aria-selected", "true");
    expect(options[0]).toHaveAttribute("aria-disabled", "true");
    expect(options[0]).toHaveTextContent(
      "压缩当前会话的上下文（当前任务结束后可用）",
    );
    expect(options[1]).toHaveAttribute("aria-disabled", "false");
  });

  it("selects and hovers by index", async () => {
    const { onSelect, onHover } = renderMenu();
    await userEvent.click(screen.getByText("项目文件"));
    expect(onSelect).toHaveBeenCalledWith(1);
    await userEvent.hover(screen.getByText("项目文件"));
    expect(onHover).toHaveBeenCalledWith(1);
  });

  it("shows the empty label without an error", () => {
    renderMenu({ rows: [] });
    expect(screen.getByRole("status")).toHaveTextContent("没有匹配项");
  });

  it("shows a fetch error as an alert", () => {
    renderMenu({ rows: [], error: "引用加载失败" });
    expect(screen.getByRole("alert")).toHaveTextContent("引用加载失败");
  });
});

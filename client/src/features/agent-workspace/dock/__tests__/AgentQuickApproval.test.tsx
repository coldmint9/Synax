import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { AgentQuickApproval } from "../AgentQuickApproval";
import type { PermissionDecision } from "../../../../adapters/transport/agentRuntime";

vi.mock("../../../../shared/hooks/useLocale", async () => {
  const { t } = await import("../../../../shared/lib/i18n");
  return { useLocale: () => ({ locale: "zh", t: t.bind(null, "zh") }) };
});

const permission = (
  allowedReplies?: string[],
  overrides: Partial<PermissionDecision> = {},
): PermissionDecision =>
  ({
    id: "p1",
    action: "ask",
    internalGate: "shell",
    coarseCategory: "high_risk",
    patterns: ["echo hello"],
    resolvedAt: null,
    metadata: {
      toolId: "run",
      args: { argv: ["echo", "hello"] },
      ...(allowedReplies ? { allowedReplies } : {}),
    },
    ...overrides,
  }) as PermissionDecision;

describe("native approval capability UI", () => {
  it("does not offer always when the CLI only supports this operation", async () => {
    const onReply = vi.fn();
    render(
      <AgentQuickApproval
        permissions={[permission(["once", "reject"])]}
        onReply={onReply}
      />,
    );
    expect(
      screen.queryByRole("button", { name: "始终允许" }),
    ).not.toBeInTheDocument();
    await userEvent.click(
      screen.getByRole("button", { name: "允许一次" }),
    );
    expect(onReply).toHaveBeenCalledWith("p1", "once");
  });

  it("offers an accessible always button in compact approvals when supported", async () => {
    const onReply = vi.fn();
    render(<AgentQuickApproval variant="mini" permissions={[permission(["once", "always", "reject"])]} onReply={onReply} />);
    await userEvent.click(screen.getByRole("button", { name: "始终允许" }));
    expect(onReply).toHaveBeenCalledWith("p1", "always");
  });

  it("retains legacy Native approval choices and explicit session approval support", () => {
    const view = render(
      <AgentQuickApproval permissions={[permission()]} onReply={vi.fn()} />,
    );
    expect(
      screen.getByRole("button", { name: "始终允许" }),
    ).toBeInTheDocument();
    view.rerender(
      <AgentQuickApproval
        permissions={[permission(["once", "always", "reject"])]}
        onReply={vi.fn()}
      />,
    );
    expect(
      screen.getByRole("button", { name: "始终允许" }),
    ).toBeInTheDocument();
  });
});

it("shows the command up front and discloses the request parameters", async () => {
  const onReply = vi.fn();
  render(<AgentQuickApproval permissions={[permission()]} onReply={onReply} />);

  expect(
    screen.getByText("echo hello"),
  ).toBeInTheDocument();
  expect(screen.queryByText("请求参数")).not.toBeInTheDocument();

  await userEvent.click(screen.getByRole("button", { name: "详情" }));
  expect(screen.getByText("请求参数")).toBeInTheDocument();
  const raw = document.querySelector(".bui-approval-raw pre");
  expect(raw?.textContent).toContain("echo");
  expect(raw?.textContent).toContain("hello");

  await userEvent.click(screen.getByRole("button", { name: "收起" }));
  expect(screen.queryByText("请求参数")).not.toBeInTheDocument();
});

it("describes a delete by its target instead of a generic write", () => {
  render(
    <AgentQuickApproval
      permissions={[
        permission(undefined, {
          internalGate: "delete",
          coarseCategory: "write",
          patterns: ["src/old.ts"],
          metadata: { toolId: "file.delete", args: { path: "src/old.ts" } },
        }),
      ]}
      onReply={vi.fn()}
    />,
  );
  expect(screen.getByText("src/old.ts")).toBeInTheDocument();
  expect(
    screen.getByRole("heading", { name: "允许删除文件？" }),
  ).toBeInTheDocument();
});

it("shows one question per queued request and replies only to the selected one", async () => {
  const onReply = vi.fn();
  render(
    <AgentQuickApproval
      permissions={[
        permission(),
        {
          ...permission(["once", "reject"]),
          id: "p2",
          metadata: {
            allowedReplies: ["once", "reject"],
            toolId: "run",
            command: "curl example.test",
            args: { workdir: "/project" },
          },
        },
      ]}
      onReply={onReply}
    />,
  );
  expect(
    screen.getByText("echo hello"),
  ).toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "下一项审批" }));
  expect(
    screen.getByText("curl example.test"),
  ).toBeInTheDocument();
  expect(screen.getByText("2 / 2")).toBeInTheDocument();
  screen.getByRole("button", { name: "允许一次" }).focus();
  await userEvent.keyboard("{Enter}");
  expect(onReply).toHaveBeenCalledWith("p2", "once");
});

it("locks in-flight approvals, reports failures and permits an explicit retry", async () => {
  let reject: (reason: Error) => void = () => {};
  const onReply = vi
    .fn()
    .mockImplementationOnce(
      () =>
        new Promise<void>((_resolve, fail) => {
          reject = fail;
        }),
    )
    .mockResolvedValue(undefined);
  render(<AgentQuickApproval permissions={[permission()]} onReply={onReply} />);
  const approve = screen.getByRole("button", { name: "允许一次" });
  await userEvent.dblClick(approve);
  expect(onReply).toHaveBeenCalledTimes(1);
  expect(approve).toBeDisabled();
  expect(screen.getByRole("status")).toHaveTextContent("正在提交");
  await act(async () => reject(new Error("Connection lost")));
  expect(screen.getByRole("alert")).toHaveTextContent("Connection lost");
  expect(approve).toBeEnabled();
  await userEvent.click(approve);
  expect(onReply).toHaveBeenCalledTimes(2);
});

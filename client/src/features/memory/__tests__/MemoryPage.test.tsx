import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, expect, it, vi } from "vitest";
import { useShellStore } from "../../../shared/state/shellStore";

import MemoryPage from "../MemoryPage";
import { createAppError } from "../../../shared/lib/errors";

const api = vi.hoisted(() => ({
  profile: vi.fn(),
  guards: vi.fn(),
  corrections: vi.fn(),
  list: vi.fn(),
  get: vi.fn(),
  create: vi.fn(),
  patch: vi.fn(),
  remove: vi.fn(),
  feedback: vi.fn(),
  exception: vi.fn(),
  resolve: vi.fn(),
  background: {
    list: vi.fn(),
    pending: vi.fn(),
    entry: vi.fn(),
    apply: vi.fn(),
    review: vi.fn(),
  },
}));

vi.mock("../../../adapters/transport/memory", () => ({ memoryApi: api }));

const history = vi.hoisted(() => vi.fn());
vi.mock("../../../adapters/transport/flow", () => ({ flowApi: { history } }));

const createdAt = "2026-01-01T00:00:00.000Z";
const updatedAt = "2026-01-02T00:00:00.000Z";

const userRecord = {
  id: "mem-user",
  projectId: "proj-1",
  kind: "preference",
  title: "旧的偏好",
  content: "提交前先跑一次聚焦测试。",
  tags: ["workflow"],
  confidence: 0.9,
  status: "active",
  origin: { source: "user", sessionId: "abc12345xyz-999", runId: null, stepId: null },
  createdAt,
  updatedAt,
  expiresAt: null,
  scope: "user",
  facet: "workflow",
  pinned: false,
};

const userSection = {
  id: "user-profile",
  label: "User profile",
  content: "旧的偏好",
  tokens: 12,
  ids: ["mem-user"],
};

const correctionItem = {
  id: "cor-1",
  projectId: "proj-1",
  scope: "project",
  subjectId: null,
  title: "重复用 npm 安装",
  recordStatus: "active",
  correction: {
    status: "active",
    severity: "high",
    cause: "review",
    enforcement: "require",
    occurrences: 3,
    firstOccurredAt: createdAt,
    lastOccurredAt: updatedAt,
    trigger: null,
    rootCause: null,
    guardRules: [{ commandRegex: "npm install" }],
    evidence: { sessionId: "sess-1", runId: "run-1", stepId: null },
  },
  origin: { source: "agent", sessionId: "sess-1", runId: "run-1", stepId: "step-1" },
  createdAt,
  updatedAt,
};

const correctionRecord = {
  ...userRecord,
  id: "cor-1",
  kind: "correction",
  title: "重复用 npm 安装",
  content: "在 pnpm 仓库里运行了 npm install。",
  scope: "project",
  correction: {
    ...correctionItem.correction,
    remedy: "提交前先核对 lockfile",
    did: "运行了 npm install",
    expected: "改用 pnpm",
    lesson: "先看 lockfile",
  },
};

function renderPage(path = "/memory") {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <MemoryPage />
    </MemoryRouter>,
  );
}

beforeEach(() => {
  vi.resetAllMocks();
  useShellStore.setState({ currentProjectId: "proj-1" });
  api.profile.mockImplementation(async (query: { scope: string }) =>
    query.scope === "user"
      ? { enabled: true, value: { scope: "user", section: userSection } }
      : { enabled: true, value: { scope: "project", section: null } },
  );
  api.corrections.mockResolvedValue({
    enabled: true,
    value: { items: [correctionItem] },
  });
  api.get.mockImplementation(async (id: string) => ({
    enabled: true,
    value: id === "cor-1" ? correctionRecord : userRecord,
  }));
  api.patch.mockResolvedValue({
    enabled: true,
    value: { ...userRecord, title: "新标题" },
  });
  api.remove.mockResolvedValue({ enabled: true, value: { ok: true } });
  api.background.list.mockResolvedValue({ enabled: true, value: { items: [], total: 0 } });
  api.background.pending.mockResolvedValue({ enabled: true, value: { items: [] } });
  api.background.apply.mockResolvedValue({ enabled: true, value: {} });
  api.background.review.mockResolvedValue({ enabled: true, value: {} });
});

it("renders profile entries with evidence and switches to the correction view", async () => {
  renderPage();

  expect(
    await screen.findByRole("heading", { name: "旧的偏好" }),
  ).toBeInTheDocument();
  expect(screen.getByText(/session:abc12345/)).toBeInTheDocument();

  await userEvent.click(screen.getByRole("tab", { name: "纠错记录" }));

  expect(await screen.findByText("运行了 npm install")).toBeInTheDocument();
  expect(screen.getByText("改用 pnpm")).toBeInTheDocument();
  expect(screen.getByText("先看 lockfile")).toBeInTheDocument();
  expect(screen.getByText(/出现次数\s*3/)).toBeInTheDocument();
  expect(screen.getByText("要求")).toBeInTheDocument();
  expect(screen.getByText("cmd:npm install")).toBeInTheDocument();
  expect(screen.getByText("生效中")).toBeInTheDocument();
  expect(screen.getByText(/session:sess-1/)).toBeInTheDocument();
});

it("marks a correction as an exception through the adapter", async () => {
  api.exception.mockResolvedValue({
    enabled: true,
    value: {
      item: {
        ...correctionItem,
        correction: { ...correctionItem.correction, status: "exception" },
      },
    },
  });
  renderPage();

  await userEvent.click(
    await screen.findByRole("tab", { name: "纠错记录" }),
  );
  await userEvent.click(
    await screen.findByRole("button", { name: "标特例 重复用 npm 安装" }),
  );

  expect(api.exception).toHaveBeenCalledWith("cor-1");
  expect(await screen.findByText("特例")).toBeInTheDocument();
});

it("edits a profile entry through the dialog", async () => {
  renderPage();

  await userEvent.click(
    await screen.findByRole("button", { name: "编辑 旧的偏好" }),
  );
  const title = await screen.findByLabelText("标题");
  await userEvent.clear(title);
  await userEvent.type(title, "新标题");
  await userEvent.click(screen.getByRole("button", { name: "保存" }));

  expect(api.patch).toHaveBeenCalledWith(
    "mem-user",
    expect.objectContaining({
      title: "新标题",
      content: "提交前先跑一次聚焦测试。",
      tags: ["workflow"],
      confidence: 0.9,
    }),
  );
  expect(
    await screen.findByRole("heading", { name: "新标题" }),
  ).toBeInTheDocument();
});

it("deletes a correction after confirming the consequence", async () => {
  renderPage();

  await userEvent.click(
    await screen.findByRole("tab", { name: "纠错记录" }),
  );
  await userEvent.click(
    await screen.findByRole("button", { name: "删除 重复用 npm 安装" }),
  );
  const dialog = await screen.findByRole("alertdialog");
  expect(
    within(dialog).getByText("删除后不会再注入后续运行，且无法恢复。"),
  ).toBeInTheDocument();
  await userEvent.click(
    within(dialog).getByRole("button", { name: "删除" }),
  );

  expect(api.remove).toHaveBeenCalledWith("cor-1");
  expect(
    screen.queryByRole("heading", { name: "重复用 npm 安装" }),
  ).not.toBeInTheDocument();
});

it("shows the disabled state while local memory is off", async () => {
  api.profile.mockResolvedValue({ enabled: false });
  api.corrections.mockResolvedValue({ enabled: false });

  renderPage();

  expect(await screen.findByText("本地记忆已关闭")).toBeInTheDocument();
  expect(screen.queryByRole("tab")).not.toBeInTheDocument();
  expect(api.corrections).toHaveBeenCalledWith(
    expect.objectContaining({ projectId: "proj-1", status: "any" }),
  );
});

const backgroundContent = { title: "灯塔", gist: "项目代号", body: "项目对外代号采用灯塔。", reviewAfter: "2027-01-01" };
const backgroundEntry = {
  ...backgroundContent, id: "entry-1", projectId: "proj-1", revision: 2,
  updatedAt, needsReview: false, publishedBy: "local", source: { kind: "user" },
};
const source = { kind: "member", agentId: "writer", channelId: "channel-a", seq: 42, messageId: "msg-1" };
const proposal = {
  id: "proposal-1", projectId: "proj-2", requestId: "request-1", createdAt,
  change: { kind: "create", content: backgroundContent }, source, status: "pending",
};

it("opens the linked project proposal, verifies the exact source message, and approves the bound project", async () => {
  const user = userEvent.setup();
  api.background.pending.mockResolvedValueOnce({ enabled: true, value: { items: [proposal] } });
  history.mockResolvedValueOnce({ events: [{ type: "message.posted", channelId: "channel-a", seq: 42, payload: { messageId: "other", text: "其他消息" } }] });
  history.mockResolvedValueOnce({ events: [{ type: "message.posted", channelId: "channel-a", seq: 42, payload: { messageId: "msg-1", text: "原始约定" } }] });

  renderPage("/memory?backgroundProjectId=proj-2&proposalId=proposal-1");
  const dialog = await screen.findByRole("dialog", { name: "提议新增背景" });
  expect(within(dialog).getByText("绑定项目 proj-2")).toBeVisible();
  expect(within(dialog).getByText(backgroundContent.body)).toBeVisible();
  expect(history).not.toHaveBeenCalled();
  await user.click(within(dialog).getByRole("button", { name: "查看原消息" }));
  expect(await within(dialog).findByText("原消息已不可用或当前无法访问。")).toBeVisible();
  expect(within(dialog).queryByText("其他消息")).toBeNull();
  await user.click(within(dialog).getByRole("button", { name: "查看原消息" }));
  expect(await within(dialog).findByText("原始约定")).toBeVisible();
  expect(history).toHaveBeenCalledWith("channel-a", 43, 1);
  await user.click(within(dialog).getByRole("button", { name: "批准" }));

  expect(api.background.review).toHaveBeenCalledWith({
    projectId: "proj-2", proposalId: "proposal-1", decision: "approve",
  });
  expect(await screen.findByText("没有待审提议。")).toBeVisible();
  expect(useShellStore.getState().currentProjectId).toBe("proj-1");
});

it("loads details on demand and blocks stale writes until reread", async () => {
  const user = userEvent.setup();
  api.background.list.mockResolvedValue({ enabled: true, value: { items: [backgroundEntry], total: 1 } });
  api.background.entry.mockResolvedValue({ enabled: true, value: { entry: backgroundEntry } });
  api.background.apply.mockRejectedValueOnce(createAppError("conflict", 409));
  renderPage();

  await act(async () => user.click(screen.getByRole("tab", { name: "共享背景" })));
  expect(await screen.findByText("复审日期 2027-01-01", {}, { timeout: 4000 })).toBeVisible();
  expect(api.background.entry).not.toHaveBeenCalled();
  await act(async () => user.click(screen.getByRole("button", { name: "查看 灯塔" })));
  const dialog = await screen.findByRole("dialog", { name: "编辑" });
  expect(within(dialog).getByLabelText("内容")).toHaveValue(backgroundContent.body);
  await user.click(within(dialog).getByRole("button", { name: "保存" }));
  expect(await within(dialog).findByRole("alert")).toHaveTextContent("原条目的版本已变化");
  expect(within(dialog).queryByRole("button", { name: "保存" })).toBeNull();
  expect(api.background.apply).toHaveBeenCalledWith({
    projectId: "proj-1",
    change: { kind: "update", entryId: "entry-1", expectedRevision: 2, content: backgroundContent },
  });
});

it("discards an old project response after switching workspaces", async () => {
  const user = userEvent.setup();
  let settle = () => {};
  api.background.list.mockImplementationOnce(() => new Promise((resolve) => {
    settle = () => resolve({ enabled: true, value: { items: [backgroundEntry], total: 1 } });
  }));
  renderPage();

  await act(async () => user.click(screen.getByRole("tab", { name: "共享背景" })));
  expect(api.background.list).toHaveBeenCalledWith("proj-1");
  act(() => useShellStore.setState({ currentProjectId: "proj-2" }));
  expect(await screen.findByText("还没有已发布的背景。")).toBeVisible();
  await act(async () => settle());

  expect(screen.getByText("绑定项目 proj-2")).toBeVisible();
  expect(screen.queryByText("灯塔")).toBeNull();
});

it("displays disabled and recovered catalogs without losing the linked project", async () => {
  const user = userEvent.setup();
  api.background.list.mockResolvedValueOnce({ enabled: false });
  renderPage("/memory?backgroundProjectId=proj-2&proposalId=proposal-1");
  expect(await screen.findByText("项目共享背景已停用")).toBeVisible();
  await user.click(screen.getByRole("button", { name: "刷新记忆" }));
  expect(await screen.findByText("此提议已处理或无法读取。")).toBeVisible();
  expect(api.background.list).toHaveBeenLastCalledWith("proj-2");
});

it("publishes explicitly entered content and reports the project capacity error", async () => {
  const user = userEvent.setup();
  api.background.apply.mockRejectedValueOnce(createAppError("Published background limit reached.", 422, "limit"));
  renderPage();

  await act(async () => user.click(screen.getByRole("tab", { name: "共享背景" })));
  await user.click(await screen.findByRole("button", { name: "发布背景" }));
  const dialog = await screen.findByRole("dialog", { name: "发布背景" });
  await user.type(within(dialog).getByLabelText("标题"), "灯塔");
  await user.type(within(dialog).getByLabelText("摘要"), "项目代号");
  await user.type(within(dialog).getByLabelText("内容"), "项目对外代号采用灯塔。");
  const publish = within(dialog).getByRole("button", { name: "发布背景" });
  await user.click(publish);
  expect(await within(dialog).findByRole("alert")).toHaveTextContent("该项目已达到 40 条共享背景的上限");

  await act(async () => user.click(publish));
  expect(api.background.apply).toHaveBeenLastCalledWith({
    projectId: "proj-1", change: {
      kind: "create",
      content: { title: "灯塔", gist: "项目代号", body: "项目对外代号采用灯塔。" },
    },
  });
});

it("allows rejection after a stale proposal's approval failed", async () => {
  const user = userEvent.setup();
  api.background.pending.mockResolvedValueOnce({ enabled: true, value: { items: [proposal] } });
  api.background.review.mockRejectedValueOnce(createAppError("conflict", 409, "conflict"));
  renderPage("/memory?backgroundProjectId=proj-2&proposalId=proposal-1");

  const dialog = await screen.findByRole("dialog", { name: "提议新增背景" });
  const approve = within(dialog).getByRole("button", { name: "批准" });
  await user.click(approve);
  expect(await within(dialog).findByRole("alert")).toHaveTextContent("原条目的版本已变化");
  expect(approve).toBeDisabled();
  await act(async () => user.click(within(dialog).getByRole("button", { name: "拒绝" })));
  expect(api.background.review).toHaveBeenLastCalledWith({
    projectId: "proj-2", proposalId: "proposal-1", decision: "reject",
  });
});

it("keeps the published tab selected after saving an entry opened from a review deep link", async () => {
  const user = userEvent.setup();
  api.background.list.mockResolvedValue({ enabled: true, value: { items: [backgroundEntry], total: 1 } });
  api.background.entry.mockResolvedValue({ enabled: true, value: { entry: backgroundEntry } });
  renderPage("/memory?backgroundProjectId=proj-1&proposalId=settled");

  const review = await screen.findByRole("dialog", { name: "审阅提议" });
  await user.click(within(review).getByRole("button", { name: "关闭" }));
  const publishedTab = screen.getByRole("tab", { name: "已发布" });
  await user.click(publishedTab);
  await act(async () => user.click(screen.getByRole("button", { name: "查看 灯塔" })));
  const edit = await screen.findByRole("dialog", { name: "编辑" });
  await act(async () => user.click(within(edit).getByRole("button", { name: "保存" })));

  expect(api.background.list).toHaveBeenCalledTimes(2);
  expect(await screen.findByRole("tab", { name: "已发布" })).toHaveAttribute("aria-selected", "true");
  expect(screen.getByRole("button", { name: "查看 灯塔" })).toBeVisible();
});

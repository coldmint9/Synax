import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, it, vi } from "vitest";
import { SessionArchiveSettings } from "./SessionArchiveSettings";
import type { SessionArchiveItem } from "../../../adapters/transport/agentRuntime";
import type { GlobalConfig } from "../../../shared/contracts/config";
import { useShellStore } from "../../../shared/state/shellStore";

const api = vi.hoisted(() => ({
  list: vi.fn(),
  restore: vi.fn(),
  remove: vi.fn(),
  purge: vi.fn(),
}));
vi.mock("../../../adapters/transport/agentRuntime", () => ({
  agentRuntimeApi: {
    listSessionArchives: api.list,
    restoreSessionArchive: api.restore,
    permanentlyDeleteSessionArchive: api.remove,
    purgeSessionArchives: api.purge,
  },
}));

function item(id: string): SessionArchiveItem {
  return {
    archiveBatchId: id,
    rootSessionId: id,
    title: `会话 ${id}`,
    prompt: "",
    projectId: "p1",
    archivedAt: "2026-12-04T08:00:00.000Z",
    sessionCount: 2,
    scheduledDeletionAt: null,
  };
}

function renderSettings() {
  render(
    <SessionArchiveSettings
      config={{} as GlobalConfig}
      onUpdate={async () => {}}
    />,
  );
}


async function enabledBulkButton(name: string) {
  const button = await screen.findByRole("button", { name });
  await waitFor(() => expect(button).toBeEnabled());
  return button;
}

beforeEach(() => {
  api.list.mockReset();
  api.restore.mockReset();
  api.remove.mockReset();
  api.purge.mockReset();
  useShellStore.setState({ projects: [] });
});

it("deletes every archived batch from one confirmation", async () => {
  api.list.mockResolvedValue({ items: [item("a"), item("b")], totalCount: 2 });
  api.purge.mockResolvedValue({
    ok: true,
    deletedBatchCount: 2,
    deletedSessionCount: 3,
  });
  renderSettings();

  await userEvent.click(
    await enabledBulkButton("全部删除"),
  );
  const dialog = await screen.findByRole("dialog");
  expect(within(dialog).getByText(/全部 2 个归档批次/)).toBeTruthy();

  await userEvent.click(
    within(dialog).getByRole("button", { name: "彻底删除" }),
  );

  await waitFor(() => expect(api.purge).toHaveBeenCalledTimes(1));
  expect(api.purge).toHaveBeenCalledWith({ projectId: undefined, q: undefined });
  await waitFor(() => expect(api.list).toHaveBeenCalledTimes(2));
  expect(api.list).toHaveBeenLastCalledWith({
    projectId: undefined,
    q: undefined,
    limit: 20,
    offset: 0,
  });
});

it("scopes the delete to the current filter", async () => {
  useShellStore.setState({
    projects: [{ id: "p1", name: "项目一" } as never],
  });
  api.list.mockResolvedValue({ items: [item("a")], totalCount: 1 });
  api.purge.mockResolvedValue({
    ok: true,
    deletedBatchCount: 1,
    deletedSessionCount: 2,
  });
  renderSettings();

  await screen.findByRole("button", { name: "全部删除" });
  await userEvent.selectOptions(
    screen.getByRole("combobox", { name: "按项目筛选" }),
    "p1",
  );
  await waitFor(() =>
    expect(api.list).toHaveBeenCalledWith({
      projectId: "p1",
      q: undefined,
      limit: 20,
      offset: 0,
    }),
  );

  await userEvent.click(await enabledBulkButton("删除筛选结果"));
  const dialog = await screen.findByRole("dialog");
  expect(within(dialog).getByText(/当前筛选命中 1 个归档批次/)).toBeTruthy();

  await userEvent.click(
    within(dialog).getByRole("button", { name: "彻底删除" }),
  );

  await waitFor(() => expect(api.purge).toHaveBeenCalledTimes(1));
  expect(api.purge).toHaveBeenCalledWith({ projectId: "p1", q: undefined });
});

it("deletes nothing when the confirmation is cancelled", async () => {
  api.list.mockResolvedValue({ items: [item("a")], totalCount: 1 });
  renderSettings();

  await userEvent.click(
    await enabledBulkButton("全部删除"),
  );
  const dialog = await screen.findByRole("dialog");
  await userEvent.click(within(dialog).getByRole("button", { name: "取消" }));

  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(api.purge).not.toHaveBeenCalled();
});

it("disables the bulk action when no session is archived", async () => {
  api.list.mockResolvedValue({ items: [], totalCount: 0 });
  renderSettings();

  expect(
    await screen.findByRole("button", { name: "全部删除" }),
  ).toBeDisabled();
});

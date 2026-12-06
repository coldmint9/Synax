import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GlobalSearch } from "../GlobalSearch";
import { agentRuntimeApi, type AgentSession } from "../../../adapters/transport/agentRuntime";
import { workspaceSearchApi } from "../../../adapters/transport/workspaceSearch";
import { configApi } from "../../../adapters/transport/config";
import { useShellStore } from "../../../shared/state/shellStore";

const sessions = [
  { id: "s1", projectId: "route-project", title: "MCP 会话", prompt: "hi", profileId: "synax", sessionMetadata: {} },
] as AgentSession[];

function Location() {
  const location = useLocation();
  return <output data-testid="location">{location.pathname}{location.search}</output>;
}

function mount(path = "/projects/route-project/sessions") {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <textarea aria-label="Editor" />
      <GlobalSearch />
      <Location />
    </MemoryRouter>,
  );
}

function shortcut(metaKey = false) {
  fireEvent.keyDown(window, { key: "f", metaKey, ctrlKey: !metaKey });
}





async function search(query = "mcp") {
  shortcut();
  fireEvent.change(screen.getByRole("combobox"), { target: { value: query } });
  await waitFor(() => expect(screen.getAllByRole("option")).toHaveLength(4));
}

beforeEach(() => {
  useShellStore.setState({
    currentProjectId: "stored-project",
    projects: [],
    preferences: { ...useShellStore.getState().preferences, locale: "zh" },
  });
  vi.spyOn(agentRuntimeApi, "searchSessions").mockResolvedValue({
    items: sessions.map((session) => ({ session, snippet: "MCP 会话正文", kind: "message" })),
    hasMore: false,
    terms: ["mcp"],
    indexing: { ready: 1, pending: 0, total: 1 },
  } as never);
  vi.spyOn(workspaceSearchApi, "searchFiles").mockResolvedValue({
    query: "mcp",
    items: [
      { path: "src/mcp.ts", absolutePath: "/repo/mcp.ts", line: 12, preview: "const mcp = true;" },
    ],
    truncated: false,
  });
  vi.spyOn(workspaceSearchApi, "searchFileNames").mockResolvedValue({
    query: "mcp",
    items: [
      { path: "src/mcpServer.ts", absolutePath: "/repo/mcpServer.ts", score: 9 },
    ],
    truncated: false,
  });
  vi.spyOn(configApi, "openFile").mockResolvedValue();
});

afterEach(() => vi.restoreAllMocks());

describe("GlobalSearch", () => {
  it("opens from Command/Control F, keeps focus and closes on Escape", () => {
    mount();
    const editor = screen.getByRole("textbox", { name: "Editor" });
    editor.focus();
    const event = new KeyboardEvent("keydown", { key: "f", metaKey: true, bubbles: true, cancelable: true });
    act(() => { editor.dispatchEvent(event); });
    expect(event.defaultPrevented).toBe(true);
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(screen.getByRole("combobox")).toHaveFocus();
    fireEvent.keyDown(screen.getByRole("combobox"), { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(editor).toHaveFocus();
  });

  it("opens from the toolbar entry and the native menu", () => {
    mount();
    act(() => { document.dispatchEvent(new CustomEvent("global-search:open")); });
    expect(screen.getByRole("combobox")).toHaveFocus();
    fireEvent.keyDown(screen.getByRole("combobox"), { key: "Escape" });
    act(() => { document.dispatchEvent(new CustomEvent("menu:search-sessions")); });
    expect(screen.getByRole("combobox")).toHaveFocus();
  });

  it("groups conversations, files, contents and settings in one list", async () => {
    mount();
    await search();
    expect(within(screen.getByRole("group", { name: "会话" })).getAllByRole("option")).toHaveLength(1);
    expect(within(screen.getByRole("group", { name: "文件" })).getAllByRole("option")).toHaveLength(1);
    expect(within(screen.getByRole("group", { name: "内容" })).getAllByRole("option")).toHaveLength(1);
    expect(within(screen.getByRole("group", { name: "设置" })).getAllByRole("option")).toHaveLength(1);
    
    const groups = screen.getAllByRole("group").map((group) => group.getAttribute("aria-label"));
    expect(groups.indexOf("文件")).toBeLessThan(groups.indexOf("内容"));
    expect(screen.getAllByRole("option")[0]).toHaveAttribute("aria-selected", "true");
    
    expect(
      screen.getByRole("group", { name: "文件" }).querySelector("mark")
        ?.textContent,
    ).toBe("mcp");
  });

  it("caps a busy group so the other groups stay on the first screen", async () => {
    vi.mocked(agentRuntimeApi.searchSessions).mockResolvedValue({
      items: Array.from({ length: 12 }, (_, index) => ({
        session: { ...sessions[0], id: `s${index}`, title: `MCP 会话 ${index}` },
        snippet: "MCP 会话正文",
        kind: "message",
      })),
      hasMore: true,
      terms: ["mcp"],
      indexing: { ready: 12, pending: 0, total: 12 },
    } as never);

    mount();
    shortcut();
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "mcp" } });
    const sessionGroup = await screen.findByRole("group", { name: "会话" });
    await waitFor(() =>
      expect(
        within(sessionGroup).getAllByRole("option").length,
      ).toBeGreaterThan(1),
    );

    const collapsed = within(sessionGroup).getAllByRole("option");
    expect(collapsed.length).toBeLessThan(12);
    expect(collapsed[collapsed.length - 1]).toHaveTextContent("显示全部 12 条");
    
    for (const label of ["文件", "内容", "设置"]) {
      expect(screen.getByRole("group", { name: label })).toBeInTheDocument();
    }

    fireEvent.click(collapsed[collapsed.length - 1]);
    await waitFor(() =>
      expect(within(sessionGroup).getAllByRole("option")).toHaveLength(13),
    );
  });

  it("opens the highlighted result with Enter and follows the row order", async () => {
    mount();
    await search();
    const input = screen.getByRole("combobox");
    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(screen.getAllByRole("option")[1]).toHaveAttribute("aria-selected", "true");
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(configApi.openFile).toHaveBeenCalledWith("/repo/mcpServer.ts"));
    expect(screen.queryByRole("dialog")).toBeNull();

    await search();
    fireEvent.click(screen.getAllByRole("option")[2]);
    await waitFor(() => expect(configApi.openFile).toHaveBeenCalledWith("/repo/mcp.ts", 12));
  });

  it("opens a session and a settings section from their groups", async () => {
    mount();
    await search();
    fireEvent.keyDown(screen.getByRole("combobox"), { key: "Enter" });
    expect(screen.getByTestId("location")).toHaveTextContent(
      "/projects/route-project/sessions?session=s1",
    );

    await search();
    fireEvent.click(screen.getAllByRole("option")[3]);
    await waitFor(() =>
      expect(screen.getByTestId("location")).toHaveTextContent(
        "/settings?section=mcpServers",
      ),
    );
  });

  it("does not search without a workspace and says what is missing", async () => {
    useShellStore.setState({ currentProjectId: null });
    mount("/");
    shortcut();
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "mcp" } });
    await waitFor(() =>
      expect(screen.getByText(/请先打开一个工作区/)).toBeInTheDocument(),
    );
    expect(agentRuntimeApi.searchSessions).not.toHaveBeenCalled();
    expect(workspaceSearchApi.searchFiles).not.toHaveBeenCalled();
    expect(workspaceSearchApi.searchFileNames).not.toHaveBeenCalled();
  });

  it("reports a file search failure inline instead of toasting it", async () => {
    vi.mocked(workspaceSearchApi.searchFiles).mockRejectedValue(new Error("项目没有注册工作区"));
    mount();
    shortcut();
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "mcp" } });
    expect(await screen.findByRole("alert")).toHaveTextContent("项目没有注册工作区");
    expect(screen.getByRole("button", { name: "重试" })).toBeInTheDocument();
  });
});

import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, it, expect, vi } from "vitest";
const git = vi.hoisted(() => ({ useWorkspaceGit: vi.fn() }));
vi.mock("../workspaceGitStore", () => ({
  useWorkspaceGit: git.useWorkspaceGit,
}));
vi.mock("./GitActionDialog", () => ({
  default: ({ intent, session, onTaskReady }: any) => (
    <div role="dialog" aria-label={intent}>
      <span>{session.id}</span>
      <button onClick={onTaskReady}>Done</button>
    </div>
  ),
}));
const remote = vi.hoisted(() => ({ discover: vi.fn() }));
vi.mock("../../../adapters/transport/remotePr", () => ({ remotePrApi: remote }));
import ComposerGitActions, {
  COMPOSER_MR_ENTRY_VISIBLE,
} from "./ComposerGitActions";
import type { AgentSession } from "../../../adapters/transport/agentRuntime";
const mrTest = COMPOSER_MR_ENTRY_VISIBLE ? it : it.skip;
const withoutEntries = COMPOSER_MR_ENTRY_VISIBLE ? it.skip : it;
const session = { id: "owner", projectId: "p" } as AgentSession;
beforeEach(() => {
  vi.clearAllMocks();
  git.useWorkspaceGit.mockReturnValue({
    repositories: [{ status: "ready", dirty: true, unpushedCommitCount: 1 }],
  });
  remote.discover.mockResolvedValue({
    rootId: "r",
    branch: "feature",
    headSha: "a".repeat(40),
    dirty: false,
    remotes: [
      { name: "origin", host: "gitlab.com", path: "group/app", provider: "gitlab" },
    ],
    branches: ["main"],
  });
});
describe("composer Git surface", () => {
  withoutEntries("offers no Commit or Push entry and reads no workspace Git", () => {
    git.useWorkspaceGit.mockReturnValue({
      repositories: [
        { status: "ready", dirty: true, unpushedCommitCount: 3, rootId: "first" },
        { status: "ready", dirty: true, unpushedCommitCount: 2, rootId: "second" },
      ],
    });
    const { container } = render(
      <ComposerGitActions
        session={session}
        projectId="p"
        ensureSession={vi.fn()}
        onOpenConversation={vi.fn()}
      />,
    );
    expect(container).toBeEmptyDOMElement();
    expect(screen.queryByRole("button", { name: /Commit|Push/ })).toBeNull();
    
    
    expect(git.useWorkspaceGit).not.toHaveBeenCalled();
  });
  mrTest("opens the merge request review from the composer entry", async () => {
    const ensure = vi.fn();
    const open = vi.fn();
    render(
      <ComposerGitActions
        session={session}
        projectId="p"
        ensureSession={ensure}
        onOpenConversation={open}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "MR", exact: true }));
    expect(await screen.findByRole("dialog", { name: "mr" })).toHaveTextContent(
      "owner",
    );
    expect(ensure).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText("Done"));
    expect(open).toHaveBeenCalledWith("owner");
  });
  mrTest("creates the owning session only after the entry is clicked", async () => {
    const ensure = vi.fn().mockResolvedValue(session);
    render(
      <ComposerGitActions
        projectId="p"
        ensureSession={ensure}
        onOpenConversation={vi.fn()}
      />,
    );
    expect(screen.getByRole("button", { name: "MR", exact: true })).toBeVisible();
    expect(ensure).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "MR", exact: true }));
    expect(await screen.findByRole("dialog", { name: "mr" })).toHaveTextContent(
      "owner",
    );
    expect(ensure).toHaveBeenCalledTimes(1);
  });
  mrTest("keeps the entry hidden until a repository has unpushed commits", () => {
    git.useWorkspaceGit.mockReturnValue({
      repositories: [{ status: "ready", dirty: true, unpushedCommitCount: 0 }],
    });
    const { container } = render(
      <ComposerGitActions
        session={session}
        projectId="p"
        ensureSession={vi.fn()}
        onOpenConversation={vi.fn()}
      />,
    );
    expect(container).toBeEmptyDOMElement();
  });
  mrTest("names the merge request button after the workspace platform", async () => {
    remote.discover.mockResolvedValue({
      rootId: "r",
      branch: "feature",
      headSha: "a".repeat(40),
      dirty: false,
      remotes: [
        { name: "origin", host: "github.com", path: "acme/app", provider: "github" },
      ],
      branches: ["main"],
    });
    render(
      <ComposerGitActions
        session={session}
        projectId="p"
        ensureSession={vi.fn()}
        onOpenConversation={vi.fn()}
      />,
    );
    expect(
      await screen.findByRole("button", { name: "PR", exact: true }),
    ).toBeVisible();
    expect(screen.queryByRole("button", { name: "MR", exact: true })).toBeNull();
  });
});

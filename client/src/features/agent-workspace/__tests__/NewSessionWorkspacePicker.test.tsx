import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NewSessionWorkspacePicker } from "../NewSessionWorkspacePicker";
import { useShellStore } from "../../../shared/state/shellStore";
import type { ProjectSummary } from "../../../shared/state/shellStore";

const navigate = vi.hoisted(() => vi.fn());

vi.mock("react-router-dom", () => ({
  useNavigate: () => navigate,
}));

const project = (id: string, name: string): ProjectSummary =>
  ({ id, name, status: "healthy" }) as ProjectSummary;

beforeEach(() => {
  navigate.mockClear();
  useShellStore.setState({
    projects: [project("a", "Alpha"), project("b", "Beta")],
    preferences: { ...useShellStore.getState().preferences, locale: "zh" },
  });
});

describe("new-session workspace picker", () => {
  it("names the workspace the draft will be created in", () => {
    render(<NewSessionWorkspacePicker projectId="b" />);

    const trigger = screen.getByRole("button", { name: "选择工作区: Beta" });
    expect(trigger).toHaveTextContent("Beta");
  });

  it("moves the draft to another workspace", async () => {
    const user = userEvent.setup();
    render(<NewSessionWorkspacePicker projectId="b" />);

    await user.click(screen.getByRole("button", { name: "选择工作区: Beta" }));
    await user.click(await screen.findByRole("button", { name: /Alpha/ }));

    
    expect(navigate).toHaveBeenCalledWith("/projects/a/sessions/new");
  });

  it("stays put when the open workspace is chosen again", async () => {
    const user = userEvent.setup();
    render(<NewSessionWorkspacePicker projectId="b" />);

    await user.click(screen.getByRole("button", { name: "选择工作区: Beta" }));
    const rows = await screen.findAllByRole("button", { name: /Beta/ });
    await user.click(rows[rows.length - 1]);

    expect(navigate).not.toHaveBeenCalled();
  });

  it("keeps the workspace fixed once the draft already owns a session", () => {
    render(<NewSessionWorkspacePicker projectId="a" disabled />);

    expect(screen.getByRole("button", { name: "选择工作区: Alpha" })).toBeDisabled();
  });
});

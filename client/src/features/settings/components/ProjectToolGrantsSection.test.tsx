import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { ProjectToolGrantsSection } from "./ProjectToolGrantsSection";

const api = vi.hoisted(() => ({
  list: vi.fn(),
  revoke: vi.fn(),
}));
vi.mock("../../../shared/hooks/useLocale", () => ({
  useLocale: () => ({ locale: "zh" }),
}));
vi.mock("../../../adapters/transport/agentRuntime", () => ({
  agentRuntimeApi: {
    listProjectToolGrants: api.list,
    revokeProjectToolGrant: api.revoke,
  },
}));

describe("project tool grants", () => {
  it("shows the scope behind each grant and revokes within the current project", async () => {
    api.list.mockResolvedValueOnce({
      items: [{ projectId: "p1", toolId: "bash", permissionId: "pd1", createdAt: "now", patterns: ["npm:test", "git:diff"] }],
    }).mockResolvedValueOnce({ items: [] });
    api.revoke.mockResolvedValue({ revoked: true });
    render(<ProjectToolGrantsSection projectId="p1" />);
    expect(await screen.findByText("bash")).toBeInTheDocument();
    expect(screen.getByText(/npm:test\s+git:diff/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "撤销 bash" }));
    expect(api.revoke).toHaveBeenCalledWith("p1", "bash");
    await waitFor(() => expect(screen.getByText("暂无项目工具授权。")).toBeInTheDocument());
  });

  it("marks a grant without a recorded scope as inactive", async () => {
    api.list.mockResolvedValueOnce({
      items: [{ projectId: "p1", toolId: "file.read", permissionId: "pd2", createdAt: "now" }],
    });
    render(<ProjectToolGrantsSection projectId="p1" />);
    expect(await screen.findByText("file.read")).toBeInTheDocument();
    expect(screen.getByText("未记录范围（已失效）")).toBeInTheDocument();
  });
});

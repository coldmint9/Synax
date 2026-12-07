import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useShellStore } from "../../../shared/state/shellStore";

const lease = vi.fn();
const answerSecret = vi.fn();

vi.mock("../../../adapters/transport/terminalUse", () => ({
  terminalUseApi: { list: vi.fn(), get: vi.fn(), read: vi.fn(), lease, answerSecret },
}));


vi.mock("../sealSecret", () => ({
  SECRET_SEAL_ALG: "ECDH-P256-HKDF-SHA256-AES-256-GCM",
  sealSecret: vi.fn(async () => ({ ivB64: "aXY=", ctB64: "Y3Q=", clientPublicKeyB64: "c3BraQ==" })),
}));

const { TerminalUseCard } = await import("../ui/TerminalUseCard");
const { TerminalUseLine } = await import("../ui/TerminalUseLine");
const { terminalUseActions } = await import("../terminal-use-actions");
import type { TerminalUseModel } from "../terminal-use-model";

const model = (over: Partial<TerminalUseModel> = {}): TerminalUseModel => ({
  projectId: "p1",
  sessionId: "tu_1",
  terminalId: "pty_1",
  title: "ops@web-01",
  subtitle: "ssh · 10.0.8.12",
  transport: "ssh",
  state: "live",
  leaseOwner: "agent",
  ...over,
});

beforeEach(() => {
  lease.mockReset();
  answerSecret.mockReset();
  lease.mockResolvedValue({ ok: true, leaseOwner: "human" });
  useShellStore.setState((s) => ({ preferences: { ...s.preferences, locale: "zh" } }));
});

describe("terminal card", () => {
  it("says who is driving and offers the other side of the lease", async () => {
    const human = model({ leaseOwner: "human" });
    render(<TerminalUseCard model={human} lines={[]} />);
    const card = document.querySelector("[data-terminal-session='tu_1']") as HTMLElement;
    expect(card.dataset.state).toBe("live");
    expect(card.dataset.lease).toBe("human");
    expect(card.dataset.transport).toBe("ssh");
    expect(screen.getByText("你正在驱动")).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "交还给 Agent" }));
    expect(lease).toHaveBeenCalledWith("p1", "tu_1", "release");
  });

  it("takes the lease from the agent in one click", async () => {
    render(<TerminalUseCard model={model()} lines={[]} />);
    expect(screen.getByText("Agent 正在驱动")).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "接管" }));
    expect(lease).toHaveBeenCalledWith("p1", "tu_1", "take");
  });

  it("shows the newest three frames and keeps them out of the accessible name", () => {
    render(
      <TerminalUseCard
        model={model({ lastCommand: { command: "systemctl restart api", exitCode: 1, durationMs: 40 } })}
        lines={["line-1", "line-2", "line-3", "line-4"]}
      />,
    );
    const tail = document.querySelector(".tu-tail") as HTMLElement;
    expect(tail.getAttribute("aria-live")).toBe("off");
    expect(tail.textContent).toBe("line-2\nline-3\nline-4");
    expect(screen.getByText("systemctl restart api")).toBeTruthy();
    expect(screen.getByText("exit 1")).toBeTruthy();
  });

  it("shows output as text, never as the escapes the PTY reported", () => {
    render(
      <TerminalUseCard
        model={model()}
        lines={[
          "\x1b]2;developer@host:~/repo\x07\x1b[32m➜  repo\x1b[0m \x1b[K",
          "python3 -q\x1b[?2004l\r",
          "\x1b[1m采集第 1/5 项\x1b[0m  ",
        ]}
      />,
    );
    const tail = document.querySelector(".tu-tail") as HTMLElement;
    expect(tail.textContent).toBe("➜  repo\npython3 -q\n采集第 1/5 项");
  });

  it("offers no lease button on a terminal that already ended", () => {
    render(<TerminalUseCard model={model({ state: "exited" })} lines={[]} />);
    expect(screen.queryByRole("button", { name: "接管" })).toBeNull();
    expect(screen.getByText("已结束")).toBeTruthy();
  });

  it("reports a refused lease instead of pretending it moved", async () => {
    lease.mockRejectedValueOnce(new Error("LEASE_HELD_BY_AGENT"));
    render(<TerminalUseCard model={model()} lines={[]} />);
    await userEvent.click(screen.getByRole("button", { name: "接管" }));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toBe("LEASE_HELD_BY_AGENT"));
  });

  it("seals the typed credential and posts only the ciphertext", async () => {
    const pending = {
      formId: "form_1",
      alg: "ECDH-P256-HKDF-SHA256-AES-256-GCM",
      publicKeySpkiB64: "spki",
      expiresAt: "2099-01-01T00:00:00.000Z",
      label: "ops 密码",
      masked: "••••",
    };
    answerSecret.mockResolvedValueOnce({
      slotId: "slot_abcdefgh",
      masked: "••••",
      label: "ops 密码",
      expiresAt: "2099-01-01T00:00:00.000Z",
    });
    render(<TerminalUseCard model={model({ pendingKind: "credential", pendingSecret: pending })} lines={[]} />);
    expect(screen.getByText("等待凭据")).toBeTruthy();
    await userEvent.type(screen.getByLabelText("ops 密码"), "hunter2");
    await userEvent.click(screen.getByRole("button", { name: "提交" }));
    await waitFor(() =>
      expect(answerSecret).toHaveBeenCalledWith("p1", "tu_1", {
        formId: "form_1",
        ivB64: "aXY=",
        ctB64: "Y3Q=",
        clientPublicKeyB64: "c3BraQ==",
      }),
    );
    
    expect((screen.getByLabelText("ops 密码") as HTMLInputElement).value).toBe("");
  });
});

describe("folded terminal line", () => {
  it("states the owner and opens the drawer from the same row", async () => {
    const open = vi.spyOn(terminalUseActions, "openDrawer").mockImplementation(() => {});
    render(<TerminalUseLine model={model({ leaseOwner: "human" })} expanded={false} onToggle={() => {}} />);
    expect(screen.getByText("ops@web-01")).toBeTruthy();
    expect(screen.getByText("你正在驱动")).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "打开终端抽屉" }));
    expect(open).toHaveBeenCalledWith("p1", "pty_1");
    open.mockRestore();
  });
});

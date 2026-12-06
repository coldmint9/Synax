import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { resetStorageUpgradeGateForTests, StorageUpgradeGate } from "../StorageUpgradeGate";
import type { StorageUpgradeSnapshot } from "../../../adapters/transport/storageUpgrade";

const api = vi.hoisted(() => ({ status: vi.fn() }));
vi.mock("../../../adapters/transport/storageUpgrade", () => ({ storageUpgradeApi: api }));
const restart = vi.hoisted(() => ({ restartAfterMigration: vi.fn(() => true) }));
vi.mock("../../data-migration/restart", () => restart);
vi.mock("../../../shared/hooks/useLocale", () => ({
  useLocale: () => ({ locale: "en" }),
}));

const app = (
  <StorageUpgradeGate>
    <div>Workspace</div>
  </StorageUpgradeGate>
);

function snapshot(overrides: Partial<StorageUpgradeSnapshot> = {}): StorageUpgradeSnapshot {
  return { phase: "importing", done: 0, total: 40, failed: 0, ...overrides };
}

beforeEach(() => {
  resetStorageUpgradeGateForTests();
  api.status.mockReset();
  restart.restartAfterMigration.mockClear();
});

it("opens the app when the import already finished", async () => {
  api.status.mockResolvedValue(snapshot({ phase: "ready", done: 40 }));
  render(app);
  expect(await screen.findByText("Workspace")).toBeTruthy();
  expect(screen.queryByRole("progressbar")).toBeNull();
});

it("shows the import progress and enters the app by itself when it ends", async () => {
  api.status
    .mockResolvedValueOnce(snapshot({ done: 10 }))
    .mockResolvedValue(snapshot({ phase: "ready", done: 40 }));

  render(app);

  
  expect(await screen.findByText("Upgrading your sessions")).toBeTruthy();
  expect(screen.getByText(/40 sessions from the previous version/)).toBeTruthy();
  const bar = await screen.findByRole("progressbar");
  expect(bar.getAttribute("aria-valuenow")).toBe("10");
  expect(bar.getAttribute("aria-valuemax")).toBe("40");
  expect(screen.getByRole("status").textContent).toBe("10 / 40");
  expect(screen.queryByText("Workspace")).toBeNull();

  
  await waitFor(() => expect(screen.getByText("Workspace")).toBeTruthy(), { timeout: 4_000 });
});

it("shows a plain startup state while the runtime builds, with no migration counts", async () => {
  api.status
    .mockResolvedValueOnce(snapshot({ phase: "starting", done: 0, total: 0 }))
    .mockResolvedValue(snapshot({ phase: "ready", done: 40 }));

  render(app);

  expect(await screen.findByText("Starting")).toBeTruthy();
  
  
  expect(screen.queryByText(/previous version/)).toBeNull();
  expect(screen.queryByText("0 / 0")).toBeNull();
  expect(screen.queryByText("Workspace")).toBeNull();

  await waitFor(() => expect(screen.getByText("Workspace")).toBeTruthy(), { timeout: 4_000 });
});

it("keeps the app closed when the upgrade failed and offers a retry", async () => {
  api.status.mockResolvedValue(snapshot({ phase: "failed", done: 3 }));

  render(app);

  expect(await screen.findByText("Upgrade did not finish")).toBeTruthy();
  expect(screen.queryByText("Workspace")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(restart.restartAfterMigration).toHaveBeenCalledTimes(1);
});

it("keeps waiting when the status endpoint disappears mid-import", async () => {
  api.status
    .mockResolvedValueOnce(snapshot({ done: 4 }))
    .mockRejectedValueOnce(new Error("502"))
    .mockResolvedValue(snapshot({ phase: "ready", done: 40 }));

  render(app);

  expect(await screen.findByRole("progressbar")).toBeTruthy();
  
  expect(screen.queryByText("Workspace")).toBeNull();
  await waitFor(() => expect(screen.getByText("Workspace")).toBeTruthy(), { timeout: 4_000 });
});

it("does not lock the app behind a status endpoint that never answers", async () => {
  api.status.mockRejectedValue(new Error("404"));
  render(app);
  expect(await screen.findByText("Workspace")).toBeTruthy();
  await waitFor(() => expect(api.status).toHaveBeenCalledTimes(1));
});

it("shows measured frame progress while the last session is still converting", async () => {
  api.status.mockResolvedValue(snapshot({
    done: 107,
    total: 108,
    activity: { stage: "verifying", processed: 1024, total: 8192 },
  }));

  render(app);

  expect(await screen.findByText("107 / 108")).toBeTruthy();
  const bar = screen.getByRole("progressbar", { name: "Verifying session log" });
  expect(bar.getAttribute("aria-valuenow")).toBe("1024");
  expect(bar.getAttribute("aria-valuemax")).toBe("8192");
  expect(screen.queryByText("Workspace")).toBeNull();
});

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import type { MigrationSnapshot } from "../../../../../services/local-node/infrastructure/runtime/v2-migration/contracts";
import { DataMigrationGate } from "../DataMigrationGate";

const api = vi.hoisted(() => ({ status: vi.fn(), start: vi.fn() }));
vi.mock("../../../adapters/transport/dataMigration", () => ({ dataMigrationApi: api }));
const restart = vi.hoisted(() => ({ restartAfterMigration: vi.fn(() => true) }));
vi.mock("../restart", () => restart);
vi.mock("../../../shared/hooks/useLocale", () => ({
  useLocale: () => ({ locale: "en" }),
}));

const app = (
  <DataMigrationGate>
    <div>Workspace</div>
  </DataMigrationGate>
);

function snapshot(overrides: Partial<MigrationSnapshot> = {}): MigrationSnapshot {
  return {
    state: "pending",
    stage: "idle",
    version: "0.16.8",
    from: "/home/u/.synax/v2",
    to: "/home/u/.synax/v3",
    entries: { total: 4, copied: 0, skipped: 0, failed: 0 },
    files: { total: 10, copied: 0 },
    bytes: { total: 1000, copied: 0 },
    current: null,
    startedAt: null,
    finishedAt: null,
    error: null,
    resumed: false,
    fresh: true,
    ...overrides,
  };
}

beforeEach(() => {
  api.status.mockReset();
  api.start.mockReset();
  restart.restartAfterMigration.mockClear();
});

it("lets the app start when no migration is needed", async () => {
  api.status.mockResolvedValue(snapshot({ state: "not-needed" }));
  render(app);
  expect(await screen.findByText("Workspace")).toBeTruthy();
  expect(api.start).not.toHaveBeenCalled();
});

it("opens the app directly when a previous launch already finished migrating", async () => {
  api.status.mockResolvedValue(snapshot({ state: "done", stage: "done" }));
  render(app);
  expect(await screen.findByText("Workspace")).toBeTruthy();
  
  expect(api.start).not.toHaveBeenCalled();
  expect(restart.restartAfterMigration).not.toHaveBeenCalled();
});

it("waits for the user in the wizard, then migrates and restarts", async () => {
  api.status
    .mockResolvedValueOnce(snapshot({ state: "pending" }))
    .mockResolvedValue(
      snapshot({
        state: "running",
        stage: "copy",
        entries: { total: 4, copied: 2, skipped: 0, failed: 0 },
        bytes: { total: 1000, copied: 500 },
      }),
    );
  api.start.mockResolvedValue(snapshot({ state: "running", stage: "scan" }));

  render(app);

  
  expect(await screen.findByText("Upgrade data storage")).toBeTruthy();
  expect(screen.getByText("4")).toBeTruthy();
  expect(api.start).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Start migration" }));
  await waitFor(() => expect(api.start).toHaveBeenCalledTimes(1));
  
  await waitFor(() =>
    expect(screen.getByRole("progressbar").getAttribute("aria-valuenow")).toBe("50"),
  );
  expect(screen.queryByText("Workspace")).toBeNull();
  expect(restart.restartAfterMigration).not.toHaveBeenCalled();
});

it("restarts as soon as the backend reports done", async () => {
  api.status
    .mockResolvedValueOnce(snapshot({ state: "pending" }))
    .mockResolvedValue(snapshot({ state: "done", stage: "done" }));
  api.start.mockResolvedValue(snapshot({ state: "running" }));

  render(app);

  fireEvent.click(await screen.findByRole("button", { name: "Start migration" }));
  await waitFor(() => expect(restart.restartAfterMigration).toHaveBeenCalledTimes(1));
});

it("shows the real failure and retries on demand", async () => {
  api.status.mockResolvedValueOnce(
    snapshot({ state: "failed", stage: "idle", error: "disk is full" }),
  );
  api.start.mockResolvedValue(snapshot({ state: "running", stage: "copy" }));

  render(app);

  const alert = await screen.findByRole("alert");
  expect(alert.textContent).toContain("disk is full");
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  await waitFor(() => expect(api.start).toHaveBeenCalledTimes(1));
  expect(restart.restartAfterMigration).not.toHaveBeenCalled();
});

it("does not lock the app behind a status probe that cannot answer", async () => {
  api.status.mockRejectedValue(new Error("404"));
  render(app);
  expect(await screen.findByText("Workspace")).toBeTruthy();
});

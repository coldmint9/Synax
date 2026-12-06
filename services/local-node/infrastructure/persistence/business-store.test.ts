import { beforeEach, expect, it, vi } from "vitest";

const sidecar = vi.hoisted(() => ({ calls: [] as string[], release: [] as Array<() => void> }));
vi.mock("../runtime/ipc/sidecar-connection.js", () => ({
  runtimeClient: () => ({
    historyCommandGlobal: async ({ operation }: { operation: string }) => {
      sidecar.calls.push(operation);
      if (operation === "metadata_page") {
        await new Promise<void>((resolve) => sidecar.release.push(resolve));
        return Buffer.from(JSON.stringify({ items: [], revision: 1, after: null }));
      }
      return Buffer.from("{}");
    },
  }),
}));
import { BusinessStore } from "./business-store.js";

beforeEach(() => {
  sidecar.calls = [];
  sidecar.release = [];
});

const flushMicrotasks = () => new Promise((resolve) => setTimeout(resolve, 0));

it("coalesces concurrent refreshes of a collection into one sidecar load", async () => {
  const store = new BusinessStore();
  const first = store.refresh(["tool-grants"]);
  const second = store.refresh(["tool-grants"]);
  await flushMicrotasks();
  expect(sidecar.calls.filter((op) => op === "metadata_page")).toHaveLength(1);
  sidecar.release.forEach((release) => release());
  await Promise.all([first, second]);
});

it("returns from flush without waiting when nothing was written, and still commits writes", async () => {
  const store = new BusinessStore();
  const loading = store.refresh(["tool-grants"]);
  await flushMicrotasks();
  sidecar.release.forEach((release) => release());
  await loading;
  sidecar.calls = [];

  await store.flush();
  expect(sidecar.calls).toEqual([]);

  store.put("tool-grants", "k", { allowed: true });
  await store.flush(["tool-grants"]);
  expect(sidecar.calls).toEqual(["metadata_commit"]);
  await store.flush(["tool-grants"]);
  expect(sidecar.calls).toEqual(["metadata_commit"]);
});

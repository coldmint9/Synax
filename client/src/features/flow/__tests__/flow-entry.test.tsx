import { render, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";

const getGlobal = vi.hoisted(() => vi.fn());

vi.mock("../../../adapters/transport/config", () => ({
  configApi: { getGlobal: () => getGlobal() },
}));

import { useFlowEntryRead, useFlowEntryStore } from "../flow-entry";


function Reader() {
  useFlowEntryRead();
  return null;
}

it("reads the stored switch at the mounting commit, never at import time", async () => {
  
  
  
  expect(getGlobal).not.toHaveBeenCalled();
  expect(useFlowEntryStore.getState().loaded).toBe(false);

  getGlobal.mockResolvedValue({ config: { flow: { enabled: true } } });
  render(<Reader />);

  await waitFor(() => expect(getGlobal).toHaveBeenCalledTimes(1));
  await waitFor(() => expect(useFlowEntryStore.getState().enabled).toBe(true));
  expect(useFlowEntryStore.getState().loaded).toBe(true);
});

it("keeps one read for every reader that mounts afterwards", async () => {
  getGlobal.mockResolvedValue({ config: { flow: { enabled: true } } });
  render(<Reader />);
  render(<Reader />);

  await waitFor(() => expect(useFlowEntryStore.getState().loaded).toBe(true));
  expect(getGlobal).toHaveBeenCalledTimes(1);
});

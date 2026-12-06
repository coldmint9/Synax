import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import { MemorySettings } from "./MemorySettings";
import type { GlobalConfig } from "../../../shared/contracts/config";

function renderSettings(memoryEnabled?: boolean) {
  const onUpdate = vi.fn(async () => {});
  render(
    <MemorySettings
      config={{ memoryEnabled } as GlobalConfig}
      onUpdate={onUpdate}
    />,
  );
  return { onUpdate, toggle: screen.getByRole("switch", { name: "启用本地记忆" }) };
}

it("shows the switch as on when the config never set it", () => {
  const { toggle } = renderSettings(undefined);
  expect(toggle).toHaveAttribute("aria-checked", "true");
});

it("turns local memory off", async () => {
  const { onUpdate, toggle } = renderSettings(undefined);
  await userEvent.click(toggle);
  expect(onUpdate).toHaveBeenCalledWith({ memoryEnabled: false });
});

it("turns local memory back on", async () => {
  const { onUpdate, toggle } = renderSettings(false);
  expect(toggle).toHaveAttribute("aria-checked", "false");
  await userEvent.click(toggle);
  expect(onUpdate).toHaveBeenCalledWith({ memoryEnabled: true });
});

it("enables the profile and correction switches independently", async () => {
  const onUpdate = vi.fn(async () => {});
  render(
    <MemorySettings
      config={{ memoryEnabled: true } as GlobalConfig}
      onUpdate={onUpdate}
    />,
  );

  const profiles = screen.getByRole("switch", { name: "启用用户与项目画像" });
  const corrections = screen.getByRole("switch", { name: "启用纠错回路" });
  expect(profiles).toHaveAttribute("aria-checked", "false");
  expect(corrections).toHaveAttribute("aria-checked", "false");

  await userEvent.click(profiles);
  await userEvent.click(corrections);
  expect(onUpdate).toHaveBeenCalledWith({ memoryProfilesEnabled: true });
  expect(onUpdate).toHaveBeenCalledWith({ memoryCorrectionsEnabled: true });
});

it("keeps both sub-switches disabled while local memory is off", () => {
  render(
    <MemorySettings
      config={{ memoryEnabled: false } as GlobalConfig}
      onUpdate={vi.fn(async () => {})}
    />,
  );
  expect(screen.getByRole("switch", { name: "启用用户与项目画像" })).toBeDisabled();
  expect(screen.getByRole("switch", { name: "启用纠错回路" })).toBeDisabled();
});

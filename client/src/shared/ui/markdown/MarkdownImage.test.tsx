import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MemoryRouter } from "react-router-dom";
import { ContextMenuProvider } from "../context-menu/ContextMenuProvider";
import { copyImageToClipboard } from "../../../adapters/electron/imageClipboard";
import { MarkdownImage } from "./MarkdownImage";

vi.mock("../../../adapters/electron/imageClipboard", () => ({
  copyImageToClipboard: vi.fn(async () => true),
}));

const SRC = "blob:runtime-asset";

function renderImage() {
  return render(
    <MemoryRouter>
      <ContextMenuProvider>
        <MarkdownImage src={SRC} alt="架构图" />
      </ContextMenuProvider>
    </MemoryRouter>,
  );
}

afterEach(() => {
  Reflect.deleteProperty(window, "electronAPI");
});

describe("MarkdownImage", () => {
  it("copies the image from its right-click menu", async () => {
    renderImage();

    fireEvent.contextMenu(
      screen.getByRole("button", { name: "放大图片：架构图" }),
      { clientX: 12, clientY: 34 },
    );

    expect(await screen.findByRole("menu", { name: "架构图" })).toBeTruthy();
    fireEvent.click(screen.getByRole("menuitem", { name: "复制图片" }));

    await waitFor(() => expect(copyImageToClipboard).toHaveBeenCalledWith(SRC));
  });

  it("keeps right-click available from the keyboard", async () => {
    renderImage();

    fireEvent.keyDown(
      screen.getByRole("button", { name: "放大图片：架构图" }),
      { key: "F10", shiftKey: true },
    );

    expect(await screen.findByRole("menu", { name: "架构图" })).toBeTruthy();
  });

  it("leaves the native menu alone after the image failed to load", () => {
    renderImage();
    fireEvent.error(screen.getByRole("img", { name: "架构图" }));

    const opening = fireEvent.contextMenu(
      screen.getByRole("button", { name: "图片加载失败：架构图" }),
    );

    expect(opening).toBe(true);
    expect(screen.queryByRole("menu")).toBeNull();
  });
});

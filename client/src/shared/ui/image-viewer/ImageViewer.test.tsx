import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { copyImageToClipboard } from "../../../adapters/electron/imageClipboard";
import { ImageViewer } from "./ImageViewer";

vi.mock("../../../adapters/electron/imageClipboard", () => ({
  copyImageToClipboard: vi.fn(async () => true),
}));

const SRC = "data:image/png;base64,iVBORw0KGgo=";

describe("ImageViewer", () => {
  it("exposes zoom in, zoom out and fit controls", () => {
    const onClose = vi.fn();
    render(<ImageViewer src={SRC} alt="screenshot.png" onClose={onClose} />);

    expect(
      screen.getByRole("dialog", { name: "screenshot.png" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "100%" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "适应窗口" })).toBeDisabled();

    fireEvent.click(screen.getByRole("button", { name: "放大" }));
    expect(screen.getByRole("button", { name: "150%" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "适应窗口" })).toBeEnabled();

    fireEvent.click(screen.getByRole("button", { name: "缩小" }));
    expect(screen.getByRole("button", { name: "100%" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "放大" }));
    fireEvent.click(screen.getByRole("button", { name: "适应窗口" }));
    expect(screen.getByRole("button", { name: "100%" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "关闭图片预览" }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("copies the previewed image with the platform copy shortcut", async () => {
    render(<ImageViewer src={SRC} alt="photo.png" onClose={vi.fn()} />);

    fireEvent.keyDown(window, { key: "c", metaKey: true });
    await waitFor(() => expect(copyImageToClipboard).toHaveBeenCalledWith(SRC));

    fireEvent.keyDown(window, { key: "c", ctrlKey: true });
    await waitFor(() => expect(copyImageToClipboard).toHaveBeenCalledTimes(2));
  });

  it("offers the same copy action from the toolbar", async () => {
    render(<ImageViewer src={SRC} alt="photo.png" onClose={vi.fn()} />);

    fireEvent.click(screen.getByRole("button", { name: "复制图片" }));
    await waitFor(() => expect(copyImageToClipboard).toHaveBeenCalledWith(SRC));
  });

  it("zooms with the keyboard and clamps at the smallest level", () => {
    render(<ImageViewer src={SRC} alt="diagram.png" onClose={vi.fn()} />);
    const image = screen.getByRole("img", { name: "diagram.png" });

    fireEvent.keyDown(image, { key: "+" });
    expect(screen.getByRole("button", { name: "150%" })).toBeInTheDocument();
    for (let i = 0; i < 8; i += 1)
      fireEvent.click(screen.getByRole("button", { name: "缩小" }));
    expect(screen.getByRole("button", { name: "25%" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "缩小" })).toBeDisabled();

    fireEvent.keyDown(image, { key: "0" });
    expect(screen.getByRole("button", { name: "100%" })).toBeInTheDocument();
  });

  it("zooms continuously on a plain wheel", () => {
    render(<ImageViewer src={SRC} alt="photo.png" onClose={vi.fn()} />);
    const image = screen.getByRole("img", { name: "photo.png" });

    
    fireEvent.wheel(image, { deltaY: -100 });
    expect(screen.getByRole("button", { name: "122%" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "适应窗口" })).toBeEnabled();

    fireEvent.wheel(image, { deltaY: 100 });
    expect(screen.getByRole("button", { name: "100%" })).toBeInTheDocument();
  });

  it("clamps continuous wheel zoom at both ends", () => {
    render(<ImageViewer src={SRC} alt="photo.png" onClose={vi.fn()} />);
    const image = screen.getByRole("img", { name: "photo.png" });

    for (let i = 0; i < 10; i += 1) fireEvent.wheel(image, { deltaY: 100 });
    expect(screen.getByRole("button", { name: "25%" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "缩小" })).toBeDisabled();

    for (let i = 0; i < 30; i += 1) fireEvent.wheel(image, { deltaY: -100 });
    expect(screen.getByRole("button", { name: "600%" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "放大" })).toBeDisabled();
  });
});

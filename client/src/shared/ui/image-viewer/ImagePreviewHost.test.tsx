import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MarkdownImage } from "../markdown/MarkdownImage";
import { ImagePreviewHost } from "./ImagePreviewHost";
import { useImagePreviewStore } from "./imagePreviewStore";

vi.mock("../../../adapters/electron/imageClipboard", () => ({
  copyImageToClipboard: vi.fn(async () => true),
}));

const SRC = "blob:runtime-asset/first";
const OTHER = "blob:runtime-asset/second";

afterEach(() => {
  cleanup();
  useImagePreviewStore.getState().close();
});





function tree(rowKey: string) {
  return (
    <>
      <MarkdownImage key={rowKey} src={SRC} alt="验收截图" />
      <ImagePreviewHost />
    </>
  );
}

describe("ImagePreviewHost", () => {
  it("keeps the preview open when the row that opened it is recycled", () => {
    const view = render(tree("row-1"));

    fireEvent.click(screen.getByRole("button", { name: "放大图片：验收截图" }));
    expect(screen.getByRole("dialog", { name: "验收截图" })).toBeInTheDocument();

    
    view.rerender(tree("row-2"));
    expect(screen.getByRole("dialog", { name: "验收截图" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "关闭图片预览" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("closes once the preview is dismissed and reopens on the next click", () => {
    render(tree("row-1"));
    const trigger = screen.getByRole("button", { name: "放大图片：验收截图" });

    fireEvent.click(trigger);
    fireEvent.click(screen.getByRole("button", { name: "关闭图片预览" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    fireEvent.click(trigger);
    expect(screen.getByRole("dialog", { name: "验收截图" })).toBeInTheDocument();
  });

  it("shows the newly clicked image instead of the previous one", () => {
    const view = render(
      <>
        <MarkdownImage src={SRC} alt="第一张" />
        <ImagePreviewHost />
      </>,
    );
    fireEvent.click(screen.getByRole("button", { name: "放大图片：第一张" }));
    expect(screen.getByRole("dialog", { name: "第一张" })).toBeInTheDocument();

    view.rerender(
      <>
        <MarkdownImage src={SRC} alt="第一张" />
        <MarkdownImage src={OTHER} alt="第二张" />
        <ImagePreviewHost />
      </>,
    );
    fireEvent.click(screen.getByRole("button", { name: "放大图片：第二张" }));
    const dialog = screen.getByRole("dialog", { name: "第二张" });
    expect(dialog.querySelector("img")).toHaveAttribute("src", OTHER);
    expect(screen.queryByRole("dialog", { name: "第一张" })).not.toBeInTheDocument();
  });
});

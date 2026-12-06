import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { RuntimeAsset } from "../../../../adapters/transport/runtimeMedia";
import { useNotificationStore } from "../../../../shared/state/notificationStore";
import { useShellStore } from "../../../../shared/state/shellStore";
import { ImagePreviewHost } from "../../../../shared/ui/image-viewer/ImagePreviewHost";
import { useImagePreviewStore } from "../../../../shared/ui/image-viewer/imagePreviewStore";
import { clearMediaAssetCache } from "../../../media/useMediaAsset";
import { mediaDraftErrors, mediaDraftItems } from "../../../media/useMediaDraft";
import { useFlowStore } from "../../data/flow-store";
import type { FlowMessageAttachment } from "../../data/flow-types";
import { Composer } from "../Composer";
import { FlowAttachments } from "../flow-attachments";

const upload = vi.fn();
const metadata = vi.fn();
const blob = vi.fn();
const removeAsset = vi.fn();

vi.mock("../../../../adapters/transport/runtimeMedia", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../../../adapters/transport/runtimeMedia")>();
  return {
    ...original,
    runtimeMedia: {
      ...original.runtimeMedia,
      upload: (...args: unknown[]) => upload(...args),
      metadata: (...args: unknown[]) => metadata(...args),
      blob: (...args: unknown[]) => blob(...args),
      remove: (...args: unknown[]) => removeAsset(...args),
    },
  };
});

const asset: RuntimeAsset = {
  id: `asset_${"a".repeat(32)}`,
  projectId: "p1",
  filename: "截图.png",
  mediaType: "image/png",
  size: 2048,
  sha256: "",
  createdAt: "2026-11-13T00:00:00.000Z",
};

const expected: FlowMessageAttachment = {
  assetId: asset.id,
  name: "截图.png",
  mediaType: "image/png",
  size: 2048,
};

const png = () => new File(["image"], "截图.png", { type: "image/png" });

function fileInput(container: HTMLElement) {
  const input = container.querySelector('input[type="file"]');
  if (!input) throw new Error("file input missing");
  return input as HTMLInputElement;
}


function typeInto(editor: HTMLElement, value: string) {
  const doc = editor.ownerDocument;
  const node = doc.createTextNode(value);
  editor.appendChild(node);
  const range = doc.createRange();
  range.setStart(node, value.length);
  range.collapse(true);
  const selection = doc.defaultView!.getSelection()!;
  selection.removeAllRanges();
  selection.addRange(range);
  fireEvent.input(editor);
}

beforeEach(() => {
  useFlowStore.getState().reset();
  useShellStore.setState((s) => ({ preferences: { ...s.preferences, locale: "zh" } }));
  mediaDraftItems.reset();
  mediaDraftErrors.reset();
  clearMediaAssetCache();
  upload.mockReset();
  metadata.mockReset().mockResolvedValue({ asset });
  blob.mockReset().mockResolvedValue(new Blob(["image"], { type: "image/png" }));
  removeAsset.mockReset().mockResolvedValue(undefined);
  useImagePreviewStore.getState().close();
  useNotificationStore.setState({ notifications: [], unreadCount: 0 });
  Object.defineProperty(URL, "createObjectURL", { configurable: true, value: vi.fn(() => "blob:image") });
  Object.defineProperty(URL, "revokeObjectURL", { configurable: true, value: vi.fn() });
});

describe("flow composer attachments", () => {
  it("previews a pasted image as a thumbnail, like the work page composer", async () => {
    upload.mockResolvedValue(asset);
    const { container } = render(
      <Composer channelId="c1" defaultProjectId="p1" placeholder="说一件要办的事" onSend={() => {}} />,
    );

    fireEvent.change(fileInput(container), { target: { files: [png()] } });

    
    expect(await screen.findByRole("img", { name: "截图.png" })).toHaveProperty("src", "blob:image");
    expect(metadata).toHaveBeenCalledWith(asset.id);
    expect(blob).toHaveBeenCalledWith(asset.id, expect.any(AbortSignal));
  });

  it("sends the uploaded file with the words and empties the tray", async () => {
    upload.mockResolvedValue(asset);
    const onSend = vi.fn();
    const { container } = render(
      <Composer channelId="c1" defaultProjectId="p1" placeholder="说一件要办的事" onSend={onSend} />,
    );

    fireEvent.change(fileInput(container), { target: { files: [png()] } });
    await screen.findByRole("img", { name: "截图.png" });
    typeInto(screen.getByRole("textbox"), "看下这个截图");
    fireEvent.click(screen.getByRole("button", { name: "发送" }));

    expect(onSend).toHaveBeenCalledWith("看下这个截图", undefined, undefined, [expected]);
    expect(screen.queryByRole("img")).toBeNull();
  });

  it("uploads an existing screenshot to the newly selected workspace before sending", async () => {
    useShellStore.setState({ projects: [{ id: "p2", name: "财务" }] as ReturnType<typeof useShellStore.getState>["projects"] });
    upload.mockResolvedValueOnce(asset).mockResolvedValueOnce({ ...asset, id: "asset_second", projectId: "p2" });
    const onSend = vi.fn();
    const { container } = render(<Composer channelId="c1" defaultProjectId="p1" placeholder="发消息" onSend={onSend} />);
    const file = png();
    fireEvent.change(fileInput(container), { target: { files: [file] } });
    await screen.findByRole("img", { name: "截图.png" });
    fireEvent.click(screen.getByRole("button", { name: /目标工作区/ }));
    fireEvent.click(screen.getByRole("option", { name: "财务" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "发送" })).toBeEnabled());
    expect(upload).toHaveBeenLastCalledWith("p2", file, expect.any(AbortSignal));
    fireEvent.click(screen.getByRole("button", { name: "发送" }));
    expect(onSend).toHaveBeenCalledWith("", undefined, undefined, [{ ...expected, assetId: "asset_second", projectId: "p2" }], "p2");
  });

  it("sends a file on its own, without any text", async () => {
    upload.mockResolvedValue(asset);
    const onSend = vi.fn();
    const { container } = render(
      <Composer channelId="c1" defaultProjectId="p1" placeholder="说一件要办的事" onSend={onSend} />,
    );

    fireEvent.change(fileInput(container), { target: { files: [png()] } });
    await screen.findByRole("img", { name: "截图.png" });
    fireEvent.click(screen.getByRole("button", { name: "发送" }));

    expect(onSend).toHaveBeenCalledWith("", undefined, undefined, [expected]);
  });

  it("keeps send disabled until the upload has an asset id", async () => {
    let resolveUpload!: (value: RuntimeAsset) => void;
    upload.mockReturnValue(new Promise<RuntimeAsset>((resolve) => {
      resolveUpload = resolve;
    }));
    const { container } = render(
      <Composer channelId="c1" defaultProjectId="p1" placeholder="说一件要办的事" onSend={() => {}} />,
    );

    fireEvent.change(fileInput(container), { target: { files: [png()] } });
    expect((screen.getByRole("button", { name: "上传中" }) as HTMLButtonElement).disabled).toBe(true);

    resolveUpload(asset);
    await screen.findByRole("img", { name: "截图.png" });
    expect((screen.getByRole("button", { name: "发送" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("surfaces a failed upload and retries the same file", async () => {
    upload.mockRejectedValueOnce(new Error("网络中断")).mockResolvedValue(asset);
    const { container } = render(
      <Composer channelId="c1" defaultProjectId="p1" placeholder="说一件要办的事" onSend={() => {}} />,
    );

    fireEvent.change(fileInput(container), { target: { files: [png()] } });
    expect(await screen.findByText("上传失败")).toBeTruthy();
    expect((screen.getByRole("button", { name: "发送" }) as HTMLButtonElement).disabled).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: "重新上传 截图.png" }));
    expect(await screen.findByRole("img", { name: "截图.png" })).toBeTruthy();
    expect(upload).toHaveBeenCalledTimes(2);
  });

  it("refuses more files than the shared draft allows", async () => {
    const { container } = render(
      <Composer channelId="c1" defaultProjectId="p1" placeholder="说一件要办的事" onSend={() => {}} />,
    );
    const many = Array.from({ length: 11 }, (_, i) => new File(["x"], `f${i}.png`, { type: "image/png" }));

    fireEvent.change(fileInput(container), { target: { files: many } });

    expect((await screen.findByRole("alert")).textContent).toContain("最多 10 个文件");
    expect(upload).not.toHaveBeenCalled();
  });
});

let assetCounter = 0;


function attachment(
  name: string,
  mediaType: string,
  size = 1024,
): FlowMessageAttachment {
  assetCounter += 1;
  return {
    assetId: `asset_${assetCounter.toString(16).padStart(32, "0")}`,
    name,
    mediaType,
    size,
  };
}

const DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";


function withPreview(attachments: FlowMessageAttachment[]) {
  return render(
    <>
      <FlowAttachments attachments={attachments} />
      <ImagePreviewHost />
    </>
  );
}

describe("sent message attachments", () => {
  beforeEach(() => {
    assetCounter = 0;
  });

  it("renders a picture as a thumbnail that opens the full-screen preview", async () => {
    withPreview([attachment("截图.png", "image/png")]);

    const thumb = await screen.findByRole("button", { name: "查看图片：截图.png" });
    expect(thumb.querySelector("img")).toHaveProperty("src", "blob:image");
    expect(metadata).toHaveBeenCalledWith(expect.stringMatching(/^asset_/));

    fireEvent.click(thumb);

    const dialog = screen.getByRole("dialog", { name: "截图.png" });
    expect(dialog.querySelector("img")).toHaveProperty("src", "blob:image");
  });

  it("closes the preview on Escape and hands focus back to the thumbnail", async () => {
    withPreview([attachment("截图.png", "image/png")]);
    const thumb = await screen.findByRole("button", { name: "查看图片：截图.png" });

    thumb.focus();
    fireEvent.click(thumb);
    expect(screen.getByRole("dialog", { name: "截图.png" })).toBeTruthy();

    fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape", code: "Escape" });

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(thumb).toHaveFocus();
  });

  it("keeps pictures in a thumbnail row and files in their own chip row", () => {
    withPreview([
      attachment("截图.png", "image/png", 2048),
      attachment("报告.docx", DOCX, 3 * 1024 * 1024),
      attachment("现场.png", "image/jpeg"),
    ]);

    const pictures = screen.getByRole("list", { name: "图片附件" });
    expect(pictures.querySelectorAll(".flow-att--image")).toHaveLength(2);

    const files = screen.getByRole("list", { name: "附件" });
    expect(files.querySelectorAll("button.att")).toHaveLength(1);
    expect(screen.getByText("3.0 MB")).toBeTruthy();
  });

  it("downloads a file's bytes when its chip is clicked", async () => {
    let saved: { download: string | null; href: string | null } | undefined;
    const click = vi
      .spyOn(HTMLAnchorElement.prototype, "click")
      .mockImplementation(function (this: HTMLAnchorElement) {
        saved = { download: this.getAttribute("download"), href: this.getAttribute("href") };
      });
    try {
      withPreview([attachment("报告.docx", DOCX, 3 * 1024 * 1024)]);
      const chip = screen.getByRole("button", { name: "下载 报告.docx" });
      expect(chip.textContent).toContain("3.0 MB");

      fireEvent.click(chip);

      await waitFor(() => expect(saved).toBeDefined());
      expect(saved?.download).toBe("报告.docx");
      expect(saved?.href).toBe("blob:image");
    } finally {
      click.mockRestore();
    }
  });

  it("says so when a file's bytes are gone instead of going quiet", async () => {
    blob.mockRejectedValueOnce(new Error("附件不可用"));
    withPreview([attachment("报告.docx", DOCX)]);

    fireEvent.click(screen.getByRole("button", { name: "下载 报告.docx" }));

    await waitFor(() =>
      expect(useNotificationStore.getState().notifications[0]?.message).toBe(
        "无法下载 报告.docx",
      ),
    );
  });

  it("offers a retry when a picture fails to load", async () => {
    metadata.mockRejectedValueOnce(new Error("附件不可用"));
    withPreview([attachment("截图.png", "image/png")]);

    const failed = await screen.findByRole("button", { name: "图片加载失败：截图.png" });
    fireEvent.click(failed);

    expect(await screen.findByRole("button", { name: "查看图片：截图.png" })).toBeTruthy();
    expect(metadata).toHaveBeenCalledTimes(2);
  });

  it("counts the files past the per-message budget instead of overflowing the bubble", () => {
    const many = Array.from({ length: 12 }, (_, index) =>
      attachment(`文件${index}.docx`, DOCX),
    );
    withPreview(many);

    expect(screen.getAllByRole("button", { name: /^下载 / })).toHaveLength(10);
    expect(screen.getByText("还有 2 个附件未显示")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "下载 文件11.docx" })).toBeNull();
  });
});



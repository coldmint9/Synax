import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { agentRuntimeApi } from "../../../adapters/transport/agentRuntime";
import { runtimeMedia } from "../../../adapters/transport/runtimeMedia";
import { MarkdownRenderer } from "../../../shared/ui/markdown/MarkdownRenderer";
import { SessionMarkdown } from "../SessionMarkdown";
import { TranscriptSessionProvider } from "../SessionTranscriptContext";
import { resolveMarkdownImage, runtimeAssetId, useWorkspaceMarkdownImages } from "../WorkspaceMarkdownImage";
import { clearMarkdownImageSources } from "../markdownImageSource";
import { ImagePreviewHost } from "../../../shared/ui/image-viewer/ImagePreviewHost";

vi.mock("../../../adapters/transport/agentRuntime", () => ({
  agentRuntimeApi: { getSessionEnvironmentFileMedia: vi.fn() },
}));
vi.mock("../../../adapters/transport/runtimeMedia", () => ({
  runtimeMedia: { blob: vi.fn() },
}));
const readMedia = vi.mocked(agentRuntimeApi.getSessionEnvironmentFileMedia);
const readAsset = vi.mocked(runtimeMedia.blob);
const revoke = vi.fn();

beforeEach(() => {
  readMedia.mockReset().mockResolvedValue(new Blob(["image"], { type: "image/png" }));
  readAsset.mockReset().mockResolvedValue(new Blob(["shot"], { type: "image/jpeg" }));
  vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:test/image");
  vi.spyOn(URL, "revokeObjectURL").mockImplementation(revoke);
  revoke.mockClear();
  clearMarkdownImageSources();
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); clearMarkdownImageSources(); });

it.each(["screens/config.png", "/repo/screens/config.png", "file:///repo/screens/config.png"])("loads session image %s through the media API and previews it", async (src) => {
  const { unmount } = render(<TranscriptSessionProvider sessionId="session-1" workspacePath="/repo">
    <SessionMarkdown content={`![JSON 配置](${src})`} />
    <ImagePreviewHost />
  </TranscriptSessionProvider>);
  expect(await screen.findByRole("img", { name: "JSON 配置" })).toHaveAttribute("src", "blob:test/image");
  expect(readMedia).toHaveBeenCalledWith("session-1", "screens/config.png", undefined);
  fireEvent.click(screen.getByRole("button", { name: "放大图片：JSON 配置" }));
  expect(screen.getByRole("dialog").querySelector("img")).toHaveAttribute("src", "blob:test/image");
  unmount();
  expect(revoke).not.toHaveBeenCalled();
});

it("keeps a resolved screenshot across virtual-window remounts", async () => {
  const tree = () => (
    <TranscriptSessionProvider sessionId="session-1" workspacePath="/repo">
      <SessionMarkdown content="![首页验收](asset:asset_abc123)" />
    </TranscriptSessionProvider>
  );
  const first = render(tree());
  await screen.findByRole("img", { name: "首页验收" });
  first.unmount();

  render(tree());
  
  expect(screen.getByRole("img", { name: "首页验收" })).toHaveAttribute("src", "blob:test/image");
  expect(document.querySelector(".markdown-image-pending")).toBeNull();
  expect(readAsset).toHaveBeenCalledTimes(1);
  expect(readMedia).not.toHaveBeenCalled();
});

it("reserves the intrinsic image box before the pixels decode", async () => {
  vi.stubGlobal("createImageBitmap", vi.fn().mockResolvedValue({ width: 1200, height: 675, close: vi.fn() }));
  render(<TranscriptSessionProvider sessionId="session-1" workspacePath="/repo">
    <SessionMarkdown content="![首页验收](asset:asset_abc123)" />
  </TranscriptSessionProvider>);
  const image = await screen.findByRole("img", { name: "首页验收" });
  expect(image).toHaveAttribute("width", "1200");
  expect(image).toHaveAttribute("height", "675");
  vi.unstubAllGlobals();
});

it("holds a placeholder box instead of collapsing the row while the first image loads", async () => {
  let complete!: (blob: Blob) => void;
  readAsset.mockImplementationOnce(() => new Promise((resolve) => { complete = resolve; }));
  render(<TranscriptSessionProvider sessionId="session-1" workspacePath="/repo">
    <SessionMarkdown content="![首页验收](asset:asset_abc123)" />
  </TranscriptSessionProvider>);
  const placeholder = document.querySelector(".markdown-image-pending");
  expect(placeholder).not.toBeNull();
  expect(screen.queryByRole("status")).toBeNull();
  complete(new Blob(["shot"], { type: "image/jpeg" }));
  expect(await screen.findByRole("img", { name: "首页验收" })).toBeInTheDocument();
});

it("loads a runtime screenshot asset referenced as asset:<id>", async () => {
  render(<TranscriptSessionProvider sessionId="session-1" workspacePath="/repo">
    <SessionMarkdown content="![首页验收](asset:asset_abc123)" />
  </TranscriptSessionProvider>);
  expect(await screen.findByRole("img", { name: "首页验收" })).toHaveAttribute("src", "blob:test/image");
  expect(readAsset).toHaveBeenCalledWith("asset_abc123");
  expect(readMedia).not.toHaveBeenCalled();
});

it("reads a bare runtime asset id in a reply as runtime media, not a workspace file", async () => {
  const tree = () => (
    <TranscriptSessionProvider sessionId="session-1" workspacePath="/repo">
      <SessionMarkdown content="![LLM Provider 三个按钮（1280×800）](asset_c02221bece9e4ff6b502bd23e00eec46)" />
    </TranscriptSessionProvider>
  );
  const first = render(tree());
  expect(await screen.findByRole("img", { name: "LLM Provider 三个按钮（1280×800）" })).toHaveAttribute("src", "blob:test/image");
  expect(readAsset).toHaveBeenCalledWith("asset_c02221bece9e4ff6b502bd23e00eec46");
  expect(readMedia).not.toHaveBeenCalled();
  
  first.unmount();
  render(tree());
  expect(screen.getByRole("img", { name: "LLM Provider 三个按钮（1280×800）" })).toHaveAttribute("src", "blob:test/image");
  expect(readAsset).toHaveBeenCalledTimes(1);
});

it("recovers a screenshot whose runtime id was wrapped in a made-up path", async () => {
  
  const id = "asset_2e5b537217164493a2c6e838b39e135b";
  render(<TranscriptSessionProvider sessionId="session-1" workspacePath="/repo">
    <SessionMarkdown content={`![分支下拉列表](/Users/developer/.synax-assets/${id})`} />
  </TranscriptSessionProvider>);
  expect(await screen.findByRole("img", { name: "分支下拉列表" })).toHaveAttribute("src", "blob:test/image");
  expect(readAsset).toHaveBeenCalledWith(id);
  expect(readMedia).not.toHaveBeenCalled();
});

describe("runtime asset id detection", () => {
  const id = "asset_2e5b537217164493a2c6e838b39e135b";
  const uuid = "2e5b537217164493a2c6e838b39e135b";

  it("accepts the scheme, a bare id, and an id wrapped in a path", () => {
    expect(runtimeAssetId(`asset:${id}`)).toBe(id);
    expect(runtimeAssetId(id)).toBe(id);
    expect(runtimeAssetId(`/Users/developer/.synax-assets/${id}`)).toBe(id);
    expect(runtimeAssetId(`file:///Users/developer/.synax-assets/${id}`)).toBe(id);
    expect(runtimeAssetId(`C:\\Users\\developer\\.synax-assets\\${id}`)).toBe(id);
  });

  it("restores the prefix and dashes a reply dropped from the id", () => {
    expect(runtimeAssetId(`asset:${uuid}`)).toBe(id);
    expect(runtimeAssetId(`asset:2e5b5372-1716-4493-a2c6-e838b39e135b`)).toBe(id);
    expect(runtimeAssetId(`asset:${uuid.toUpperCase()}`)).toBe(id);
    expect(runtimeAssetId(uuid)).toBe(id);
  });

  it("leaves remote images and ordinary workspace paths alone", () => {
    expect(runtimeAssetId(`https://example.com/${id}`)).toBeUndefined();
    expect(runtimeAssetId("asset_notes/logo.png")).toBeUndefined();
    expect(runtimeAssetId("screens/asset_2e5b.png")).toBeUndefined();
  });
});

it("resolves a reply that wrote asset:<uuid> without the asset_ prefix", async () => {
  render(<TranscriptSessionProvider sessionId="session-1" workspacePath="/repo">
    <SessionMarkdown content="![工作页 title-only 会话行（2× 渲染）](asset:2e0916db5e184b53a1e0104cd76d60f0)" />
  </TranscriptSessionProvider>);
  expect(await screen.findByRole("img", { name: "工作页 title-only 会话行（2× 渲染）" })).toHaveAttribute("src", "blob:test/image");
  expect(readAsset).toHaveBeenCalledWith("asset_2e0916db5e184b53a1e0104cd76d60f0");
  expect(readMedia).not.toHaveBeenCalled();
});

it("keeps a workspace path that merely starts with asset_ as a file", async () => {
  render(<TranscriptSessionProvider sessionId="session-1" workspacePath="/repo">
    <SessionMarkdown content="![图标](asset_notes/logo.png)" />
  </TranscriptSessionProvider>);
  await screen.findByRole("img", { name: "图标" });
  expect(readMedia).toHaveBeenCalledWith("session-1", "asset_notes/logo.png", undefined);
  expect(readAsset).not.toHaveBeenCalled();
});

it("resolves reference-root images", async () => {
  render(<TranscriptSessionProvider sessionId="s" workspacePath="/repo" roots={[{ rootId: "ref", name: "ref", workspacePath: "/reference" }]}>
    <SessionMarkdown content="![参考](file:///reference/ui.png)" />
  </TranscriptSessionProvider>);
  await screen.findByRole("img");
  expect(readMedia).toHaveBeenCalledWith("s", "ui.png", "ref");
});

function Preview({ content }: { content: string }) {
  const images = useWorkspaceMarkdownImages({ sessionId: "s", path: "docs/guide.md", rootId: "ref" });
  return <MarkdownRenderer content={content} {...images} />;
}

it("resolves encoded paths relative to the Markdown document", async () => {
  render(<Preview content="![截图](../images/my%20screen.png)" />);
  await screen.findByRole("img");
  expect(readMedia).toHaveBeenCalledWith("s", "images/my screen.png", "ref");
});

it("keeps external images external", () => {
  render(<Preview content="![外部](https://example.com/a.png)" />);
  expect(screen.getByRole("img")).toHaveAttribute("src", "https://example.com/a.png");
  expect(readMedia).not.toHaveBeenCalled();
});

it("shows a read error and recovers when the image source changes", async () => {
  readMedia.mockRejectedValueOnce(new Error("missing"));
  const { rerender } = render(<Preview content="![截图](missing.png)" />);
  await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("图片加载失败：截图"));
  expect(screen.queryByRole("img")).toBeNull();
  rerender(<Preview content="![截图](available.png)" />);
  expect(await screen.findByRole("img")).toHaveAttribute("src", "blob:test/image");
});

it("retries a failed image when its row is mounted again", async () => {
  readMedia.mockRejectedValueOnce(new Error("missing"));
  const content = "![截图](retry.png)";
  const { unmount } = render(<Preview content={content} />);
  await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("图片加载失败：截图"));
  unmount();
  render(<Preview content={content} />);
  expect(await screen.findByRole("img")).toHaveAttribute("src", "blob:test/image");
  expect(readMedia).toHaveBeenCalledTimes(2);
});

it("does not expose stale image results after navigation", async () => {
  let complete!: (blob: Blob) => void;
  readMedia.mockImplementationOnce(() => new Promise((resolve) => { complete = resolve; }));
  const { rerender } = render(<Preview content="![旧图](old.png)" />);
  rerender(<Preview content="![新图](new.png)" />);
  await screen.findByRole("img", { name: "新图" });
  complete(new Blob(["old"]));
  await waitFor(() => expect(URL.createObjectURL).toHaveBeenCalledTimes(1));
});

describe("image path boundaries", () => {
  it.each(["../../outside.png", "javascript:alert(1)", "/outside/image.png"])("rejects %s", (src) => {
    expect(resolveMarkdownImage(src, { sessionId: "s", path: "docs/guide.md", workspacePath: "/repo" })).toBeNull();
  });
});

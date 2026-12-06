import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { copyImageToClipboard } from "./imageClipboard";

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const clipboardDescriptor = Object.getOwnPropertyDescriptor(navigator, "clipboard");

function pngBlob() {
  return new Blob([PNG], { type: "image/png" });
}

function mockFetch(blob: Blob | (() => Promise<Blob>)) {
  const fetchMock = vi.fn(async () => ({
    ok: true,
    blob: typeof blob === "function" ? blob : async () => blob,
  }));
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

function electronClipboard(result: boolean | Error = true) {
  const copyImageToClipboard = vi.fn(async () =>
    result instanceof Error ? Promise.reject(result) : result,
  );
  Object.defineProperty(window, "electronAPI", {
    configurable: true,
    value: { copyImageToClipboard },
  });
  return copyImageToClipboard;
}

function webClipboard(write: (items: unknown[]) => Promise<void> = async () => {}) {
  vi.stubGlobal("ClipboardItem", class {
    constructor(public readonly items: Record<string, Blob>) {}
  });
  const writeMock = vi.fn(write);
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { write: writeMock },
  });
  return writeMock;
}

beforeEach(() => {
  vi.unstubAllGlobals();
});

afterEach(() => {
  Reflect.deleteProperty(window, "electronAPI");
  if (clipboardDescriptor)
    Object.defineProperty(navigator, "clipboard", clipboardDescriptor);
  else Reflect.deleteProperty(navigator, "clipboard");
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("copyImageToClipboard", () => {
  it("writes the PNG bytes through the desktop clipboard", async () => {
    mockFetch(pngBlob());
    const native = electronClipboard();
    const write = webClipboard();

    await expect(copyImageToClipboard("blob:preview")).resolves.toBe(true);

    expect(native).toHaveBeenCalledOnce();
    expect(new Uint8Array(native.mock.calls[0][0] as ArrayBuffer)).toEqual(PNG);
    expect(write).not.toHaveBeenCalled();
  });

  it("falls back to the renderer clipboard when the desktop path fails", async () => {
    mockFetch(pngBlob());
    electronClipboard(false);
    const write = webClipboard();

    await expect(copyImageToClipboard("blob:preview")).resolves.toBe(true);

    expect(write).toHaveBeenCalledOnce();
    const items = write.mock.calls[0][0] as unknown as Array<{
      items: Record<string, Blob>;
    }>;
    expect(items[0].items["image/png"]).toBeInstanceOf(Blob);
  });

  it("tries the renderer clipboard when the desktop bridge throws", async () => {
    mockFetch(pngBlob());
    electronClipboard(new Error("no native image"));
    const write = webClipboard();

    await expect(copyImageToClipboard("blob:preview")).resolves.toBe(true);
    expect(write).toHaveBeenCalledOnce();
  });

  it("reports a failure when neither clipboard path accepts the image", async () => {
    mockFetch(pngBlob());
    electronClipboard(false);
    webClipboard(async () => {
      throw new Error("permission denied");
    });

    await expect(copyImageToClipboard("blob:preview")).resolves.toBe(false);
  });

  it("reports a failure when the image bytes cannot be read", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: false })));
    const native = electronClipboard();

    await expect(copyImageToClipboard("https://example.test/none.png")).resolves.toBe(false);
    expect(native).not.toHaveBeenCalled();
  });

  it("converts an undecodable format before handing it to the clipboard", async () => {
    mockFetch(new Blob(["jpeg"], { type: "image/jpeg" }));
    const native = electronClipboard();
    const close = vi.fn();
    vi.stubGlobal("createImageBitmap", vi.fn(async () => ({ width: 4, height: 2, close })));
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
      drawImage: vi.fn(),
    } as unknown as CanvasRenderingContext2D);
    vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation((callback) => {
      callback(pngBlob());
    });

    await expect(copyImageToClipboard("blob:preview")).resolves.toBe(true);

    expect(close).toHaveBeenCalledOnce();
    expect(new Uint8Array(native.mock.calls[0][0] as ArrayBuffer)).toEqual(PNG);
  });
});

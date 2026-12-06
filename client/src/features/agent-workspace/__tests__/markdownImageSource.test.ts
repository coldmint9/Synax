import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  clearMarkdownImageSources,
  loadMarkdownImageSource,
  peekMarkdownImageSource,
  releaseMarkdownImageSource,
  retainMarkdownImageSource,
} from "../markdownImageSource";

let sequence = 0;
const revoked: string[] = [];
const blob = () => new Blob([new Uint8Array(1024)], { type: "image/png" });

beforeEach(() => {
  sequence = 0;
  revoked.length = 0;
  vi.spyOn(URL, "createObjectURL").mockImplementation(() => `blob:image-${sequence++}`);
  vi.spyOn(URL, "revokeObjectURL").mockImplementation((url) => { revoked.push(String(url)); });
  clearMarkdownImageSources();
});

afterEach(() => {
  clearMarkdownImageSources();
  vi.restoreAllMocks();
});

describe("markdown image sources", () => {
  it("shares one request between concurrent mounts of the same image", async () => {
    const load = vi.fn().mockResolvedValue(blob());
    const [first, second] = await Promise.all([
      loadMarkdownImageSource("s\u0000asset:one", load),
      loadMarkdownImageSource("s\u0000asset:one", load),
    ]);
    expect(load).toHaveBeenCalledTimes(1);
    expect(first.url).toBe("blob:image-0");
    expect(second.url).toBe("blob:image-0");
  });

  it("answers a remount from the cache instead of reloading", async () => {
    const load = vi.fn().mockResolvedValue(blob());
    await loadMarkdownImageSource("s\u0000asset:one", load);
    const again = await loadMarkdownImageSource("s\u0000asset:one", load);
    expect(load).toHaveBeenCalledTimes(1);
    expect(again.url).toBe("blob:image-0");
    expect(peekMarkdownImageSource("s\u0000asset:one")).toBe(again);
  });

  it("does not cache a failure, so the next mount retries", async () => {
    const load = vi.fn()
      .mockRejectedValueOnce(new Error("missing"))
      .mockResolvedValueOnce(blob());
    await expect(loadMarkdownImageSource("s\u0000shot.png", load)).rejects.toThrow("missing");
    expect(peekMarkdownImageSource("s\u0000shot.png")).toBeUndefined();
    await expect(loadMarkdownImageSource("s\u0000shot.png", load)).resolves.toMatchObject({ url: "blob:image-0" });
    expect(load).toHaveBeenCalledTimes(2);
    expect(peekMarkdownImageSource("s\u0000shot.png")).toBeDefined();
  });

  it("revokes the oldest URL once the cache is over budget", async () => {
    const load = () => Promise.resolve(blob());
    for (let index = 0; index < 80; index += 1)
      await loadMarkdownImageSource(`key-${index}`, load);
    expect(peekMarkdownImageSource("key-0")).toBeUndefined();
    expect(revoked).toContain("blob:image-0");
    expect(peekMarkdownImageSource("key-79")).toBeDefined();
  });

  it("never revokes a URL an on-screen row still shows", async () => {
    const load = () => Promise.resolve(blob());
    retainMarkdownImageSource("key-0");
    await loadMarkdownImageSource("key-0", load);
    for (let index = 1; index < 80; index += 1)
      await loadMarkdownImageSource(`key-${index}`, load);
    expect(peekMarkdownImageSource("key-0")?.url).toBe("blob:image-0");
    expect(revoked).not.toContain("blob:image-0");
    releaseMarkdownImageSource("key-0");
  });

  it("releases every URL with the cache", async () => {
    await loadMarkdownImageSource("only", () => Promise.resolve(blob()));
    clearMarkdownImageSources();
    expect(peekMarkdownImageSource("only")).toBeUndefined();
    expect(revoked).toEqual(["blob:image-0"]);
  });
});

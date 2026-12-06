import { afterEach, describe, expect, it, vi } from "vitest";
import { resetWarmedTextFonts, warmTextFonts } from "../textFonts";

const stubFontSet = (load: ((font: string, text?: string) => Promise<unknown>) | undefined) => {
  Object.defineProperty(document, "fonts", {
    configurable: true,
    value: load ? { load } : undefined,
  });
};

afterEach(() => {
  resetWarmedTextFonts();
  delete (document as unknown as { fonts?: unknown }).fonts;
});

describe("warmTextFonts", () => {
  it("asks both interface faces for the text that just arrived", () => {
    const load = vi.fn(() => Promise.resolve([]));
    stubFontSet(load);

    warmTextFonts("回复进行中");

    expect(load).toHaveBeenCalledTimes(2);
    expect(load.mock.calls[0][0]).toContain("Inter Variable");
    expect(load.mock.calls[1][0]).toContain("Noto Sans SC Variable");
    expect(load.mock.calls[0][1]).toBe("回复进行中");
  });

  it("only matches the characters added since the last warm up", () => {
    const load = vi.fn(() => Promise.resolve([]));
    stubFontSet(load);

    warmTextFonts("first line");
    warmTextFonts("first line and more");

    expect(load).toHaveBeenLastCalledWith(
      expect.stringContaining("Noto Sans SC Variable"),
      " and more",
    );
  });

  it("re-warms the whole text when it was replaced instead of extended", () => {
    const load = vi.fn(() => Promise.resolve([]));
    stubFontSet(load);

    warmTextFonts("previous answer");
    warmTextFonts("a retry");

    expect(load.mock.calls.at(-1)?.[1]).toBe("a retry");
  });

  it("is a no-op without a font set or without text", () => {
    stubFontSet(undefined);
    expect(() => warmTextFonts("回复")).not.toThrow();

    const load = vi.fn(() => Promise.resolve([]));
    stubFontSet(load);
    warmTextFonts("");
    expect(load).not.toHaveBeenCalled();
  });
});

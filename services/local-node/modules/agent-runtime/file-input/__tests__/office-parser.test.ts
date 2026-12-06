import { afterEach, describe, expect, it, vi } from "vitest";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { documentFixtures, officeTypes } from "../../__tests__/file-input-fixtures.js";






const sidecar = vi.hoisted(() => ({
  calls: [] as Array<{
    kind: "construct" | "extract" | "close";
    target?: { path: string; filename: string; mediaType: string };
    options?: unknown;
  }>,
  answer: null as
    | null
    | ((target: { path: string; filename: string; mediaType: string }) => unknown),
}));

vi.mock("../../sidecar/office-client.js", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../sidecar/office-client.js")>();
  class FakeOfficeExtractClient {
    constructor(options: unknown) {
      sidecar.calls.push({ kind: "construct", options });
    }
    close(): void {
      sidecar.calls.push({ kind: "close" });
    }
    async extract(
      target: { path: string; filename: string; mediaType: string },
      options?: unknown,
    ): Promise<unknown> {
      sidecar.calls.push({ kind: "extract", target, options });
      if (!sidecar.answer)
        throw new actual.OfficeExtractError(
          "Unavailable",
          "office 抽取通道不可用：测试未准备响应",
          { filename: target.filename },
        );
      return await sidecar.answer(target);
    }
  }
  return { ...actual, OfficeExtractClient: FakeOfficeExtractClient };
});

const fixtures = documentFixtures();
const SOCKET = "/tmp/synax-office-parser-test.sock";
const TOKEN = "test-token";

function configureSidecar(): void {
  process.env.SYNAX_RUNTIME_SIDECAR_SOCKET = SOCKET;
  process.env.SYNAX_RUNTIME_SIDECAR_TOKEN = TOKEN;
}

function clearSidecar(): void {
  delete process.env.SYNAX_RUNTIME_SIDECAR_SOCKET;
  delete process.env.SYNAX_RUNTIME_SIDECAR_TOKEN;
}


async function load(mode: "rust" | "ts" | "unset") {
  vi.resetModules();
  if (mode === "unset") delete process.env.SYNAX_OFFICE_PARSER;
  else process.env.SYNAX_OFFICE_PARSER = mode;
  
  delete process.env.SYNAX_OFFICE_TS_FALLBACK;
  await import("../builtin-parsers.js");
  const office = await import("../office-parser.js");
  const registry = await import("../registry.js");
  const logger = (await import("../../../../infrastructure/runtime/logger.js"))
    .logger;
  const clients = await import("../../sidecar/office-client.js");
  return {
    office,
    parseFileInput: registry.parseFileInput,
    fileParser: registry.fileParser,
    logger,
    OfficeExtractError: clients.OfficeExtractError,
  };
}

function extractCalls() {
  return sidecar.calls.filter((call) => call.kind === "extract");
}

const imageDirs: string[] = [];

async function spilledImage(name: string, bytes: Uint8Array): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "synax-office-parser-image-"));
  imageDirs.push(directory);
  const path = join(directory, name);
  await writeFile(path, bytes);
  return path;
}

const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function response(overrides: Record<string, unknown> = {}) {
  return {
    requestId: "req-1",
    text: "Rust 抽取正文",
    warnings: ["sidecar 警告：表格已展平"],
    stats: {
      sheets: 0,
      cells: 0,
      slides: 0,
      paragraphs: 2,
      imagesTotal: 0,
      truncated: false,
    },
    images: [],
    ...overrides,
  };
}

afterEach(async () => {
  sidecar.calls.length = 0;
  sidecar.answer = null;
  delete process.env.SYNAX_OFFICE_PARSER;
  clearSidecar();
  vi.restoreAllMocks();
  for (const directory of imageDirs.splice(0))
    await rm(directory, { recursive: true, force: true });
});

describe("office parser wiring", () => {
  it("默认模式把 docx/xlsx/pptx 交给 sidecar，并映射文本、警告与图片", async () => {
    configureSidecar();
    const imagePath = await spilledImage("image-1.png", png);
    const seen: Array<{ directory: string; bytes: number; path: string }> = [];
    sidecar.answer = async (target) => {
      const bytes = await readFile(target.path);
      seen.push({
        directory: dirname(target.path),
        bytes: bytes.length,
        path: target.path,
      });
      return response({
        images: [
          {
            path: imagePath,
            mediaType: "image/png",
            format: "png",
            alt: "季度趋势",
          },
        ],
        stats: {
          sheets: 0,
          cells: 0,
          slides: 0,
          paragraphs: 2,
          imagesTotal: 1,
          truncated: false,
        },
      });
    };
    const loaded = await load("rust");
    expect(loaded.fileParser("office-rust")).toBeDefined();
    
    expect(loaded.fileParser("docx")).toBeDefined();

    const parsed = await loaded.parseFileInput({
      filename: "报告.docx",
      mediaType: officeTypes.docx,
      bytes: fixtures.docx,
      visual: {
        maxPages: 10,
        maxImageBytes: 5 * 1024 * 1024,
        maxTotalBytes: 20 * 1024 * 1024,
      },
    });

    expect(parsed.parserId).toBe("office-rust");
    expect(parsed.text).toContain("Rust 抽取正文");
    expect(parsed.text).toContain("sidecar 警告：表格已展平");
    expect(parsed.images).toHaveLength(1);
    expect(parsed.images?.[0].page).toBe(1);
    expect(Buffer.from(parsed.images![0].bytes).equals(Buffer.from(png))).toBe(
      true,
    );
    expect(parsed.images?.[0].context).toContain("图片替代文字：季度趋势。");
    
    expect(seen).toHaveLength(1);
    expect(seen[0].bytes).toBe(fixtures.docx.length);
    expect(seen[0].path).toBe(join(seen[0].directory, "报告.docx"));
    
    expect(existsSync(seen[0].directory)).toBe(false);
  });

  it("文字模式不产出图片字节，只提示图片数量", async () => {
    configureSidecar();
    const imagePath = await spilledImage("image-2.png", png);
    sidecar.answer = () =>
      response({
        images: [{ path: imagePath, mediaType: "image/png", format: "png" }],
      });
    const loaded = await load("rust");

    const parsed = await loaded.parseFileInput({
      filename: "文字.docx",
      mediaType: officeTypes.docx,
      bytes: fixtures.docx,
    });

    expect(parsed.images).toBeUndefined();
    expect(parsed.warnings?.join("\n")).toContain(
      "文档包含 1 张嵌入图片，本次未提供给模型识别。",
    );
    expect(parsed.text).toContain("Rust 抽取正文");
  });

  it("图片读不到时保留 warning，不让整次解析失败", async () => {
    configureSidecar();
    const missing = join(tmpdir(), "synax-office-parser-missing", "gone.png");
    sidecar.answer = () =>
      response({
        images: [{ path: missing, mediaType: "image/png", format: "png" }],
      });
    const loaded = await load("rust");

    const parsed = await loaded.parseFileInput({
      filename: "缺图.docx",
      mediaType: officeTypes.docx,
      bytes: fixtures.docx,
      visual: {
        maxPages: 10,
        maxImageBytes: 5 * 1024 * 1024,
        maxTotalBytes: 20 * 1024 * 1024,
      },
    });

    expect(parsed.text).toContain("Rust 抽取正文");
    expect(parsed.images).toBeUndefined();
    expect(parsed.warnings?.join("\n")).toContain("以下图片未提供给模型识别");
  });

  it("SYNAX_OFFICE_PARSER=ts 时不注册 Rust 解析器且完全不碰 sidecar", async () => {
    configureSidecar();
    sidecar.answer = () => response();
    const loaded = await load("ts");
    expect(loaded.fileParser("office-rust")).toBeUndefined();

    const direct = await loaded.fileParser("docx")!.parse({
      filename: "报告.docx",
      mediaType: officeTypes.docx,
      bytes: fixtures.docx,
    });
    const expected = typeof direct === "string" ? direct : direct.text;

    const parsed = await loaded.parseFileInput({
      filename: "报告.docx",
      mediaType: officeTypes.docx,
      bytes: fixtures.docx,
    });

    expect(sidecar.calls).toHaveLength(0);
    expect(parsed.parserId).toBe("docx");
    expect(parsed.text).toContain(expected);
    expect(parsed.text).toContain("文档段落 & 内容");
  });

  it("sidecar 不可用时默认不换实现：带来源标识报错，只有逃生阀才回退", async () => {
    configureSidecar();
    const directories: string[] = [];
    const loaded = await load("rust");
    const error = vi.spyOn(loaded.logger, "error");
    const warn = vi.spyOn(loaded.logger, "warn");
    sidecar.answer = (target) => {
      directories.push(dirname(target.path));
      throw new loaded.OfficeExtractError(
        "Unavailable",
        "office 抽取通道不可用：socket 不存在",
        { filename: target.filename },
      );
    };

    await expect(
      loaded.parseFileInput({
        filename: "不回退.docx",
        mediaType: officeTypes.docx,
        bytes: fixtures.docx,
      }),
    ).rejects.toThrow("office 抽取通道不可用");
    expect(error).toHaveBeenCalledWith(
      expect.objectContaining({
        filename: "不回退.docx",
        mediaType: officeTypes.docx,
        source: "office-rust",
        code: "Unavailable",
      }),
      expect.stringContaining("未启用 TS 回退"),
    );
    
    expect(directories).toHaveLength(1);
    expect(existsSync(directories[0])).toBe(false);

    
    process.env.SYNAX_OFFICE_TS_FALLBACK = "1";
    const parsed = await loaded.parseFileInput({
      filename: "回退.docx",
      mediaType: officeTypes.docx,
      bytes: fixtures.docx,
    });
    expect(parsed.parserId).toBe("office-rust");
    expect(parsed.text).toContain("文档段落 & 内容");
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({
        filename: "回退.docx",
        source: "ts-fallback",
        code: "Unavailable",
        fallbackParserId: "docx",
      }),
      expect.stringContaining("已过时的内置 TS 解析器"),
    );
  });

  it("ParseFailed 在逃生阀打开时才回退，三种 office MIME 都成立", async () => {
    configureSidecar();
    const loaded = await load("rust");
    process.env.SYNAX_OFFICE_TS_FALLBACK = "1";
    const warn = vi.spyOn(loaded.logger, "warn");
    sidecar.answer = (target) => {
      throw new loaded.OfficeExtractError("ParseFailed", "解析失败", {
        filename: target.filename,
      });
    };

    for (const kind of ["docx", "xlsx", "pptx"] as const) {
      const parsed = await loaded.parseFileInput({
        filename: `样品.${kind}`,
        mediaType: officeTypes[kind],
        bytes: fixtures[kind],
      });
      expect(parsed.text.length).toBeGreaterThan(0);
      expect(parsed.parserId).toBe("office-rust");
    }
    expect(warn).toHaveBeenCalledTimes(3);
    expect(warn.mock.calls.every(([, message]) => /回退/.test(String(message)))).toBe(
      true,
    );
  });

  it("StorageFailed 在逃生阀打开时回退：日志带 fallbackParserId", async () => {
    configureSidecar();
    const directories: string[] = [];
    const loaded = await load("rust");
    process.env.SYNAX_OFFICE_TS_FALLBACK = "1";
    const warn = vi.spyOn(loaded.logger, "warn");
    sidecar.answer = (target) => {
      directories.push(dirname(target.path));
      throw new loaded.OfficeExtractError(
        "StorageFailed",
        "failed to spill extracted text: ENOSPC",
        { filename: target.filename },
      );
    };

    const input = {
      filename: "落盘失败.docx",
      mediaType: officeTypes.docx,
      bytes: fixtures.docx,
    };
    const parsed = await loaded.parseFileInput(input);

    const direct = await loaded.fileParser("docx")!.parse(input);
    const expected = typeof direct === "string" ? direct : direct.text;

    
    expect(parsed.parserId).toBe("office-rust");
    expect(parsed.text).toContain(expected);
    expect(parsed.text).toContain("文档段落 & 内容");
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({
        filename: "落盘失败.docx",
        mediaType: officeTypes.docx,
        code: "StorageFailed",
        cancelled: false,
        fallbackParserId: "docx",
      }),
      expect.stringContaining("已过时的内置 TS 解析器"),
    );
    
    expect(directories).toHaveLength(1);
    expect(existsSync(directories[0])).toBe(false);
  });

  it("sidecar 未配置时报错而不再静默换 TS 解析器", async () => {
    clearSidecar();
    const loaded = await load("rust");
    sidecar.answer = () => response();

    await expect(
      loaded.parseFileInput({
        filename: "未配置.docx",
        mediaType: officeTypes.docx,
        bytes: fixtures.docx,
      }),
    ).rejects.toThrow("Rust sidecar 未配置 office 抽取通道");

    expect(sidecar.calls).toHaveLength(0);
    expect(extractCalls()).toHaveLength(0);
  });
});

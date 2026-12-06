import { describe, expect, it, vi } from "vitest";







vi.hoisted(() => {
  process.env.SYNAX_OFFICE_PARSER = "ts";
});
import { strToU8, zipSync } from "fflate";
import {
  normalizeVisualInput,
  parseFileInput,
  registerFileParser,
} from "../file-input/index.js";
import * as officeRenderer from "../file-input/office-renderer.js";
import {
  documentFixtures,
  officeTypes,
  makePdf,
  flowchartDrawing,
  bitmapDrawing,
  officeVisualFixture,
} from "./file-input-fixtures.js";
import { MAX_EXTRACTED_CHARACTERS } from "../file-input/registry.js";
import { parsedTextPreview } from "../file-input/text-budget.js";
const fixtures = documentFixtures();
describe("file input parsers", () => {
  it("normalizes visual budgets before a parser sees them", () => {
    expect(
      normalizeVisualInput({
        maxPages: 100,
        maxImageBytes: 100 * 1024 * 1024,
        maxTotalBytes: 100 * 1024 * 1024,
        renderAll: true,
      }),
    ).toEqual({
      maxPages: 10,
      maxImageBytes: 5 * 1024 * 1024,
      maxTotalBytes: 20 * 1024 * 1024,
      renderAll: true,
    });
  });
  it.each(["docx", "xlsx", "pptx"] as const)(
    "extracts %s embedded images with source context and warns about unrendered diagrams",
    async (kind) => {
      const { createCanvas } = await import("@napi-rs/canvas");
      const canvas = createCanvas(20, 20);
      canvas.getContext("2d").fillRect(0, 0, 20, 20);
      const input = {
        filename: `visual.${kind}`,
        mediaType: officeTypes[kind],
        bytes: officeVisualFixture(kind, await canvas.encode("png")),
      };
      const renderer = vi
        .spyOn(officeRenderer, "renderOfficePdf")
        .mockRejectedValue(new Error("未安装 LibreOffice 文档渲染器"));
      try {
        const textOnly = await parseFileInput(input);
        expect(textOnly.text).toContain("图片、图表和流程图无法识别");
        expect(textOnly.images).toBeUndefined();
        expect(renderer).not.toHaveBeenCalled();
        const visual = await parseFileInput({
          ...input,
          visual: {
            maxPages: 10,
            maxImageBytes: 5 * 1024 * 1024,
            maxTotalBytes: 20 * 1024 * 1024,
          },
        });
        expect(visual.images).toHaveLength(1);
        expect(visual.images![0].context).toContain(
          kind === "docx"
            ? "word/document.xml"
            : kind === "xlsx"
              ? "xl/drawings/drawing1.xml"
              : "ppt/slides/slide1.xml",
        );
        expect(visual.images![0].context).toContain(
          kind === "docx"
            ? "Word 正文"
            : kind === "xlsx"
              ? "工作表：销售"
              : "幻灯片 2",
        );
        expect(visual.text).toContain("未安装 LibreOffice");
        expect(visual.text).toContain("矢量流程图未提供给模型识别");
        const limited = await parseFileInput({
          ...input,
          visual: { maxPages: 0, maxImageBytes: 1, maxTotalBytes: 1 },
        });
        expect(limited.images).toEqual([]);
        expect(limited.text).toContain("超过本次图片数量或体积限制");
      } finally {
        renderer.mockRestore();
      }
    },
  );
  it.each(["docx", "xlsx", "pptx"] as const)(
    "uses full layout rendering for %s charts and vector diagrams",
    async (kind) => {
      const renderer = vi
        .spyOn(officeRenderer, "renderOfficePdf")
        .mockResolvedValue(makePdf("Rendered chart", flowchartDrawing));
      try {
        const result = await parseFileInput({
          filename: `diagram.${kind}`,
          mediaType: officeTypes[kind],
          bytes: officeVisualFixture(kind, new Uint8Array(), true),
          visual: {
            maxPages: 10,
            maxImageBytes: 5 * 1024 * 1024,
            maxTotalBytes: 20 * 1024 * 1024,
          },
        });
        expect(result.images).toHaveLength(1);
        expect(result.images![0].context).toContain("第 1 页完整页面图像");
        expect(result.warnings).toEqual([]);
        expect(result.text).toContain("Rendered chart");
        expect(renderer).toHaveBeenCalledWith(expect.any(Uint8Array), kind);
      } finally {
        renderer.mockRestore();
      }
    },
  );
  it("extracts PDF text when the runtime has no default worker source", async () => {
    const { GlobalWorkerOptions } =
      await import("pdfjs-dist/legacy/build/pdf.mjs");
    const previousWorkerSrc = GlobalWorkerOptions.workerSrc;
    GlobalWorkerOptions.workerSrc = "";
    try {
      const result = await parseFileInput({
        filename: "【PRD】英国生活+_+团购店铺+-+荣汉关联配置功能.pdf",
        mediaType: "application/pdf",
        bytes: fixtures.pdf,
      });
      expect(result.text).toContain("第 1 页");
      expect(result.text).toContain("PDF text layer");
      expect(GlobalWorkerOptions.workerSrc).toMatch(
        /^file:.*\/legacy\/build\/pdf\.worker\.mjs$/,
      );
    } finally {
      GlobalWorkerOptions.workerSrc = previousWorkerSrc;
    }
  });
  it("bounds OOXML expansion before parsing XML", async () => {
    const entries: Record<string, Uint8Array> = {};
    for (let index = 0; index < 20_001; index++)
      entries[`word/${index}.xml`] = new Uint8Array(1);
    await expect(
      parseFileInput({
        filename: "large.docx",
        mediaType: officeTypes.docx,
        bytes: zipSync(entries),
      }),
    ).rejects.toThrow("解压尺寸");
  });
  it("allows an extension to override a built-in format and restores it on unregister", async () => {
    const input = {
      filename: "scan.pdf",
      mediaType: "application/pdf",
      bytes: fixtures.pdf,
    };
    const remove = registerFileParser({
      id: "pdf-ocr-extension",
      supports: (file) => file.mediaType === "application/pdf",
      parse: async () => "OCR text",
    });
    try {
      expect((await parseFileInput(input)).parserId).toBe("pdf-ocr-extension");
    } finally {
      remove();
    }
    expect((await parseFileInput(input)).parserId).toBe("pdf");
  });
  it.each(["txt", "md", "csv", "json", "html", "ts", "unknown"])(
    "reads character files regardless of .%s extension",
    async (ext) => {
      const result = await parseFileInput({
        filename: `notes.${ext}`,
        mediaType: "application/octet-stream",
        bytes: Buffer.from("中文内容\nhello"),
      });
      expect(result.text).toContain("中文内容\nhello");
      expect(result.parserId).toBe("character-text");
    },
  );
  it("decodes UTF-16 with a BOM and rejects invalid encodings and binary controls", async () => {
    expect(
      (
        await parseFileInput({
          filename: "utf16.txt",
          mediaType: "text/plain",
          bytes: Buffer.concat([
            Buffer.from([255, 254]),
            Buffer.from("中文", "utf16le"),
          ]),
        })
      ).text,
    ).toContain("中文");
    for (const bytes of [
      Buffer.from([0xff, 0x81, 0x99]),
      Buffer.from([65, 0, 66]),
      Buffer.from([1, 2, 3]),
    ])
      await expect(
        parseFileInput({
          filename: "binary.bin",
          mediaType: "application/octet-stream",
          bytes,
        }),
      ).rejects.toMatchObject({ code: "UNSUPPORTED_FILE" });
  });
  it("reads text files written by Windows editors and captures", async () => {
    const gb18030 = Buffer.from([0xd3, 0xc3, 0xbb, 0xa7, 0xb7, 0xb4, 0xc0, 0xa1]);
    expect(
      (
        await parseFileInput({
          filename: "long_text_7535f480.txt",
          mediaType: "text/plain",
          bytes: gb18030,
        })
      ).text,
    ).toContain("用户反馈");
    
    expect(
      (
        await parseFileInput({
          filename: "cut.txt",
          mediaType: "text/plain",
          bytes: gb18030.subarray(0, 7),
        })
      ).text,
    ).toContain("用户反");
    const terminal = await parseFileInput({
      filename: "capture.log",
      mediaType: "text/plain",
      bytes: Buffer.from("\u001b[31merror\u001b[0m: 构建失败\n", "utf8"),
    });
    expect(terminal.text).toContain("error: 构建失败");
    expect(terminal.text).not.toContain("\u001b");
  });
  it("keeps the readable prefix of a file cut inside a UTF-8 character", async () => {
    const result = await parseFileInput({
      filename: "long_text_cut.txt",
      mediaType: "text/plain",
      bytes: Buffer.from("中文内容", "utf8").subarray(0, 4),
    });
    expect(result.text).toBe("文件：long_text_cut.txt\n中");
    expect(result.parserId).toBe("character-text");
  });
  it("does not reinterpret binary payloads as legacy text", async () => {
    const gb18030 = Buffer.from([0xd3, 0xc3, 0xbb, 0xa7, 0xb7, 0xb4, 0xc0, 0xa1]);
    
    await expect(
      parseFileInput({
        filename: "payload.bin",
        mediaType: "application/octet-stream",
        bytes: gb18030,
      }),
    ).rejects.toMatchObject({ code: "UNSUPPORTED_FILE" });
    for (const bytes of [
      Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82]),
      Buffer.from([0, 255, 1, 2, 0xfe, 0x80]),
    ])
      await expect(
        parseFileInput({
          filename: "binary.txt",
          mediaType: "text/plain",
          bytes,
        }),
      ).rejects.toMatchObject({ code: "UNSUPPORTED_FILE" });
  });
  it("extracts PDF text with page markers", async () => {
    const result = await parseFileInput({
      filename: "paper.pdf",
      mediaType: "application/pdf",
      bytes: fixtures.pdf,
    });
    expect(result.text).toContain("第 1 页");
    expect(result.text).toContain("PDF text layer");
  });
  it.each([flowchartDrawing, bitmapDrawing])(
    "renders vector diagrams and embedded bitmaps with text context",
    async (drawing) => {
      const result = await parseFileInput({
        filename: "visual.pdf",
        mediaType: "application/pdf",
        bytes: makePdf("Diagram context", drawing),
        visual: {
          maxPages: 10,
          maxImageBytes: 5 * 1024 * 1024,
          maxTotalBytes: 20 * 1024 * 1024,
        },
      });
      expect(result.text).toContain("Diagram context");
      expect(result.images).toHaveLength(1);
      expect(result.images![0].page).toBe(1);
      expect(Buffer.from(result.images![0].bytes).subarray(0, 8)).toEqual(
        Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
      );
      expect(result.warnings).toEqual([]);
      const { createCanvas, loadImage } = await import("@napi-rs/canvas");
      const decoded = await loadImage(Buffer.from(result.images![0].bytes));
      const canvas = createCanvas(decoded.width, decoded.height);
      const context = canvas.getContext("2d");
      context.drawImage(decoded, 0, 0);
      const pixel =
        drawing === flowchartDrawing
          ? context.getImageData(144, 320, 1, 1).data
          : context.getImageData(160, 360, 1, 1).data;
      expect(pixel[drawing === flowchartDrawing ? 2 : 0]).toBeGreaterThan(200);
      expect(pixel[1]).toBeLessThan(100);
      expect(Math.max(decoded.width, decoded.height)).toBeLessThanOrEqual(2000);
    },
  );
  it("warns text-only models about vector diagrams and scanned pages", async () => {
    for (const [text, drawing] of [
      ["Diagram context", flowchartDrawing],
      ["", bitmapDrawing],
    ]) {
      const result = await parseFileInput({
        filename: "visual.pdf",
        mediaType: "application/pdf",
        bytes: makePdf(text, drawing),
      });
      expect(result.images).toEqual([]);
      expect(result.text).toContain("图片和流程图无法识别");
      expect(result.text).toContain("第 1 页");
      expect(result.text).toContain("请在回复中明确告知用户");
    }
  });
  it("renders scanned pages even without a text layer", async () => {
    const result = await parseFileInput({
      filename: "scan.pdf",
      mediaType: "application/pdf",
      bytes: makePdf("", bitmapDrawing),
      visual: {
        maxPages: 1,
        maxImageBytes: 5 * 1024 * 1024,
        maxTotalBytes: 20 * 1024 * 1024,
      },
    });
    expect(result.images).toHaveLength(1);
    expect(result.warnings).toEqual([]);
  });
  it("keeps PDF text and reports a failed page render", async () => {
    const canvas = await import("@napi-rs/canvas");
    const render = vi
      .spyOn(canvas.default, "createCanvas")
      .mockImplementationOnce(() => {
        throw new Error("Canvas unavailable");
      });
    try {
      const result = await parseFileInput({
        filename: "diagram.pdf",
        mediaType: "application/pdf",
        bytes: makePdf("Preserved context", flowchartDrawing),
        visual: {
          maxPages: 1,
          maxImageBytes: 5 * 1024 * 1024,
          maxTotalBytes: 20 * 1024 * 1024,
        },
      });
      expect(result.text).toContain("Preserved context");
      expect(result.text).toContain("第 1 页的图片或流程图渲染失败");
      expect(result.images).toEqual([]);
    } finally {
      render.mockRestore();
    }
  });
  it("reports omitted pages when page or byte budgets are exhausted", async () => {
    for (const visual of [
      {
        maxPages: 1,
        maxImageBytes: 5 * 1024 * 1024,
        maxTotalBytes: 20 * 1024 * 1024,
      },
      { maxPages: 10, maxImageBytes: 1, maxTotalBytes: 1 },
    ]) {
      const result = await parseFileInput({
        filename: "large.pdf",
        mediaType: "application/pdf",
        bytes: makePdf("Context", flowchartDrawing, 2),
        visual,
      });
      expect(result.images!.length).toBeLessThanOrEqual(1);
      expect(result.text).toContain("第 2 页");
      expect(result.text).toContain("超过本次图片数量或体积限制");
      expect(result.text).toContain("Context");
    }
  });
  it("extracts DOCX paragraphs and table cells", async () => {
    const result = await parseFileInput({
      filename: "report.docx",
      mediaType: officeTypes.docx,
      bytes: fixtures.docx,
    });
    expect(result.text).toContain("文档段落 & 内容");
    expect(result.text).toContain("表格单元\t42");
  });
  it("extracts DOCX headers and footers together with the main body", async () => {
    const bytes = Buffer.from(
      zipSync({
        "word/document.xml": strToU8(
          '<w:document xmlns:w="urn:word"><w:body><w:p><w:r><w:t>正文</w:t></w:r></w:p></w:body></w:document>',
        ),
        "word/header1.xml": strToU8(
          '<w:hdr xmlns:w="urn:word"><w:p><w:r><w:t>页眉</w:t></w:r></w:p></w:hdr>',
        ),
        "word/footer1.xml": strToU8(
          '<w:ftr xmlns:w="urn:word"><w:p><w:r><w:t>页脚</w:t></w:r></w:p></w:ftr>',
        ),
      }),
    );
    const result = await parseFileInput({
      filename: "report.docx",
      mediaType: officeTypes.docx,
      bytes,
    });
    expect(result.text).toContain("正文");
    expect(result.text).toContain("页眉");
    expect(result.text).toContain("页脚");
  });
  it("extracts XLSX sheets, cell addresses, values and cached formulas", async () => {
    const result = await parseFileInput({
      filename: "sales.xlsx",
      mediaType: officeTypes.xlsx,
      bytes: fixtures.xlsx,
    });
    for (const expected of [
      "工作表：销售",
      "A1: 收入",
      "C1: 123.5",
      "D1: 中文",
      "E1: TRUE",
      "F1: 247",
    ])
      expect(result.text).toContain(expected);
  });
  it("extracts PPTX slides in presentation order", async () => {
    const result = await parseFileInput({
      filename: "slides.pptx",
      mediaType: officeTypes.pptx,
      bytes: fixtures.pptx,
    });
    expect(result.text).toContain("幻灯片 1\n第一张");
    expect(result.text).toContain("幻灯片 2\n第二张");
  });
  it("supports trusted parser extensions without changing model capabilities", async () => {
    const input = {
      filename: "custom.bin",
      mediaType: "application/x-custom",
      bytes: Buffer.from([0xff, 0]),
    };
    await expect(parseFileInput(input)).rejects.toMatchObject({
      code: "UNSUPPORTED_FILE",
    });
    const unregister = registerFileParser({
      id: "fixture-custom",
      supports: (file) => file.mediaType === input.mediaType,
      parse: async () => "工具扩展内容",
    });
    try {
      expect(await parseFileInput(input)).toMatchObject({
        parserId: "fixture-custom",
        text: "文件：custom.bin\n工具扩展内容",
      });
    } finally {
      unregister();
    }
    await expect(parseFileInput(input)).rejects.toMatchObject({
      code: "UNSUPPORTED_FILE",
    });
  });
  it("reports corrupt, empty and exceptionally large document text explicitly", async () => {
    await expect(
      parseFileInput({
        filename: "bad.pdf",
        mediaType: "application/pdf",
        bytes: Buffer.from("%PDF-broken"),
      }),
    ).rejects.toMatchObject({ code: "FILE_PARSE_FAILED" });
    await expect(
      parseFileInput({
        filename: "empty.pdf",
        mediaType: "application/pdf",
        bytes: makePdf(""),
      }),
    ).rejects.toMatchObject({ code: "FILE_TEXT_EMPTY" });
    await expect(
      parseFileInput({
        filename: "huge.txt",
        mediaType: "text/plain",
        bytes: Buffer.from("a".repeat(MAX_EXTRACTED_CHARACTERS + 1)),
      }),
    ).rejects.toMatchObject({ code: "FILE_TEXT_TOO_LARGE" });
  });
  it("never exceeds a preview budget, even below the truncation notice", () => {
    for (const budget of [0, 10, 100, 1_000]) {
      const preview = parsedTextPreview("a".repeat(5_000), budget);
      expect(preview.text.length).toBeLessThanOrEqual(budget);
      expect(preview.truncated).toBe(true);
      expect(preview.totalCharacters).toBe(5_000);
    }
  });
  it("keeps text above the model preview budget available to callers", async () => {
    const result = await parseFileInput({
      filename: "large.txt",
      mediaType: "text/plain",
      bytes: Buffer.from("a".repeat(150_000)),
    });
    expect(result.text.length).toBeGreaterThan(100_000);
    expect(result.text).not.toContain("已截断");
  });
});

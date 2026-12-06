import { beforeEach, describe, expect, it, vi } from "vitest";
import * as mediaCapabilities from "../media-capabilities.js";
import { Hono } from "hono";
import { strToU8, zipSync } from "fflate";
import fs from "node:fs";
import path from "node:path";
import { runtimeAssetRoutes } from "../../../transport/http/runtime-assets.js";
import { agentSessionRuntime } from "../session-runtime.js";
import { agentRuntimeStore } from "../session-store.js";
import {
  createAsset,
  modelContentParts,
  bindAssets,
  sessionHasAsset,
} from "../media-assets.js";
import {
  nativeInputCapabilities,
  resolveMediaMessages,
} from "../media-capabilities.js";
import { importToolContent } from "../media-tool-content.js";
import { mediaReadTool } from "../tools/media-read.js";
import { officeExtractTool } from "../tools/office-extract.js";
import {
  documentFixtures,
  officeTypes,
  makePdf,
  flowchartDrawing,
  bitmapDrawing,
  officeVisualFixture,
} from "./file-input-fixtures.js";
import { resolveFileParts } from "../file-input/index.js";
import { MAX_PARSED_CHARACTERS } from "../file-input/registry.js";
import { contentText } from "../content-parts.js";
import {
  executorInput,
  resetAgentRuntimeFixtures,
} from "./agent-runtime-fixtures.js";
import type { ResolvedModelSelection } from "../../../infrastructure/llm-runtime/types.js";
const selection: ResolvedModelSelection = {
  model: "fixture/text",
  modelId: "text",
  providerId: "fixture",
  apiFormat: "openai",
  provider: {
    id: "fixture",
    label: "Fixture",
    npm: "@ai-sdk/deepseek",
    env: [],
    models: [],
    supported: true,
  },
  config: {
    providerId: "fixture",
    apiKey: "fixture",
    baseUrl: "http://localhost:9876/v1",
  },
  modelDef: { id: "text", label: "Text", inputModalities: ["text"] },
};
const fixtures = documentFixtures();
beforeEach(resetAgentRuntimeFixtures);
describe("document inputs independent of provider capabilities", () => {
  const visionSelection: ResolvedModelSelection = {
    ...selection,
    provider: { ...selection.provider, npm: "@ai-sdk/openai" },
    modelDef: { ...selection.modelDef, inputModalities: ["text", "image"] },
  };
  it("reads ten PDF visual pages while retaining the source and every rendered asset", async () => {
    const session = agentSessionRuntime.create(executorInput);
    const asset = await createAsset(
      session.projectId,
      "ten-pages.pdf",
      makePdf("Context", flowchartDrawing, 10),
      "application/pdf",
    );
    await bindAssets(session.id, [{ type: "file", assetId: asset.id }], session.projectId);
    const capability = vi
      .spyOn(mediaCapabilities, "sessionInputCapabilities")
      .mockResolvedValue(nativeInputCapabilities(visionSelection));
    try {
      const read = await mediaReadTool.execute({
        sessionId: session.id,
        runId: null,
        stepId: null,
        toolCallId: "read-pdf",
        toolId: "media.read",
        category: "read",
        mutability: "read",
        args: { assetId: asset.id },
      });
      const images = read.contentParts!.filter((p) => p.type === "image");
      expect(images).toHaveLength(10);
      expect(sessionHasAsset(session.id, asset.id)).toBe(true);
      for (const image of images)
        expect(sessionHasAsset(session.id, image.assetId)).toBe(true);
    } finally {
      capability.mockRestore();
    }
  });
  it("accepts scanned PDF uploads and warns a text model when no text layer exists", async () => {
    const session = agentSessionRuntime.create(executorInput);
    const form = new FormData();
    form.set("projectId", session.projectId);
    form.set(
      "file",
      new File([new Uint8Array(makePdf("", bitmapDrawing))], "scan.pdf", {
        type: "application/pdf",
      }),
    );
    const response = await new Hono()
      .route("/assets", runtimeAssetRoutes)
      .request("/assets", { method: "POST", body: form });
    expect(response.status).toBe(201);
    const { asset } = await response.json();
    const messages = await resolveMediaMessages(
      [
        {
          role: "user",
          content: modelContentParts([{ type: "file", assetId: asset.id }]),
        },
      ],
      selection,
      session.projectId,
    );
    expect(JSON.stringify(messages)).toContain("图片和流程图无法识别");
    expect((messages[0].content as any[]).every((p) => p.type === "text")).toBe(
      true,
    );
  });
  it("uploads a document above the preview budget and pages its text with media.read", async () => {
    const session = agentSessionRuntime.create(executorInput);
    const body = `${"x".repeat(150_000)}TAIL-MARKER${"y".repeat(50_000)}`;
    const form = new FormData();
    form.set("projectId", session.projectId);
    form.set("file", new File([body], "large.txt", { type: "text/plain" }));
    const response = await new Hono()
      .route("/assets", runtimeAssetRoutes)
      .request("/assets", { method: "POST", body: form });
    expect(response.status).toBe(201);
    const { asset } = await response.json();
    await bindAssets(session.id, [{ type: "file", assetId: asset.id }], session.projectId);
    const call = (args: Record<string, unknown>, toolCallId: string) =>
      mediaReadTool.execute({
        sessionId: session.id,
        runId: null,
        stepId: null,
        toolCallId,
        toolId: "media.read",
        category: "read",
        mutability: "read",
        args,
      });

    const first = await call({ assetId: asset.id }, "read-large");
    const preview = first.contentParts?.find((part) => part.type === "text");
    if (preview?.type !== "text") throw new Error("expected a text preview");
    expect(preview.text.length).toBeLessThanOrEqual(100_000);
    expect(preview.text).toContain("已截断");
    expect(preview.text).toContain("media.read");
    expect(preview.text).not.toContain("TAIL-MARKER");
    const head = Number(/此处显示前 (\d+) 字符/.exec(preview.text)?.[1]);
    expect(head).toBeGreaterThan(0);

    const paged = await call(
      { assetId: asset.id, offset: head, limit: 100_000 },
      "read-large-page",
    );
    const page = paged.contentParts?.[0];
    if (page?.type !== "text") throw new Error("expected a text page");
    expect(page.text).toContain("TAIL-MARKER");
    expect(page.text).not.toContain("已截断");
    expect(paged.result).toMatchObject({
      offset: head,
      totalCharacters: body.length + "文件：large.txt\n".length,
    });
  });
  it("parses an XLSX above the preview budget instead of failing the upload", async () => {
    const session = agentSessionRuntime.create(executorInput);
    const cell = "日常发布计划条目".repeat(6);
    const rows = Array.from(
      { length: 3_000 },
      (_, index) =>
        `<row r="${index + 1}"><c r="A${index + 1}" t="inlineStr"><is><t>${cell}${index}</t></is></c></row>`,
    ).join("");
    const bytes = zipSync({
      
      
      "[Content_Types].xml": strToU8(
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>',
      ),
      "_rels/.rels": strToU8(
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>',
      ),
      "xl/workbook.xml": strToU8(
        '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="计划" sheetId="1" r:id="rId1"/></sheets></workbook>',
      ),
      "xl/_rels/workbook.xml.rels": strToU8(
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>',
      ),
      "xl/worksheets/sheet1.xml": strToU8(
        `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${rows}</sheetData></worksheet>`,
      ),
    });
    const form = new FormData();
    form.set("projectId", session.projectId);
    form.set(
      "file",
      new File([new Uint8Array(bytes)], "日常发布计划.xlsx", {
        type: officeTypes.xlsx,
      }),
    );
    const response = await new Hono()
      .route("/assets", runtimeAssetRoutes)
      .request("/assets", { method: "POST", body: form });
    expect(response.status).toBe(201);
    const { asset } = await response.json();
    await bindAssets(session.id, [{ type: "file", assetId: asset.id }], session.projectId);
    const read = await mediaReadTool.execute({
      sessionId: session.id,
      runId: null,
      stepId: null,
      toolCallId: "read-large-xlsx",
      toolId: "media.read",
      category: "read",
      mutability: "read",
      args: { assetId: asset.id },
    });
    const preview = read.contentParts?.find((part) => part.type === "text");
    if (preview?.type !== "text") throw new Error("expected a text preview");
    expect(preview.text).toContain("工作表：计划");
    expect(preview.text).toContain("已截断");
    expect(preview.text.length).toBeLessThanOrEqual(100_000);
  });
  it("sends a document above the preview budget as a paged preview instead of rejecting the turn", async () => {
    const session = agentSessionRuntime.create(executorInput);
    const asset = await createAsset(
      session.projectId,
      "日常发布计划.xlsx",
      Buffer.from("计划行\n".repeat(120_000), "utf8"),
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    );
    const resolved = await resolveFileParts(
      [
        { type: "text", text: "分析一下" },
        { type: "file", assetId: asset.id },
      ],
      session.projectId,
    );
    const joined = contentText(resolved);
    expect(joined).toContain("分析一下");
    expect(joined).toContain("已截断");
    expect(joined).toContain("media.read");
    expect(joined.length).toBeLessThanOrEqual(MAX_PARSED_CHARACTERS);
  });
  it.each([flowchartDrawing, bitmapDrawing])(
    "sends PDF visual pages with text context to an image model",
    async (drawing) => {
      const session = agentSessionRuntime.create(executorInput);
      const asset = await createAsset(
        session.projectId,
        "diagram.pdf",
        makePdf("Surrounding context", drawing),
        "application/pdf",
      );
      const messages = await resolveMediaMessages(
        [
          {
            role: "user",
            content: modelContentParts([
              { type: "text", text: "Explain the diagram" },
              { type: "file", assetId: asset.id },
            ]),
          },
        ],
        visionSelection,
        session.projectId,
      );
      const content = messages[0].content as any[];
      expect(
        content
          .filter((p) => p.type === "text")
          .map((p) => p.text)
          .join("\n"),
      ).toContain("Surrounding context");
      expect(
        content
          .filter((p) => p.type === "text")
          .map((p) => p.text)
          .join("\n"),
      ).toContain("第 1 页完整页面图像");
      const image = content.find((p) => p.type === "file");
      expect(image.mediaType).toBe("image/png");
      expect(Buffer.from(image.data).subarray(1, 4).toString()).toBe("PNG");
    },
  );
  it.each([
    selection,
    {
      ...selection,
      modelDef: { ...selection.modelDef, inputModalities: undefined },
    },
  ])(
    "warns text-only and undeclared models about unread PDF diagrams",
    async (model) => {
      const session = agentSessionRuntime.create(executorInput);
      const asset = await createAsset(
        session.projectId,
        "diagram.pdf",
        makePdf("Visible text", flowchartDrawing),
        "application/pdf",
      );
      const messages = await resolveMediaMessages(
        [
          {
            role: "user",
            content: modelContentParts([{ type: "file", assetId: asset.id }]),
          },
        ],
        model,
        session.projectId,
      );
      expect(
        (messages[0].content as any[]).every((p) => p.type === "text"),
      ).toBe(true);
      expect(JSON.stringify(messages)).toContain("Visible text");
      expect(JSON.stringify(messages)).toContain("图片和流程图无法识别");
    },
  );
  it("shares the image budget across PDFs and sends page images through backend adapters", async () => {
    const session = agentSessionRuntime.create(executorInput);
    const assets = await Promise.all(
      ["a", "b"].map((name) =>
        createAsset(
          session.projectId,
          `${name}.pdf`,
          makePdf("Context", flowchartDrawing),
          "application/pdf",
        ),
      ),
    );
    const parts = assets.map((asset) => ({
      type: "file" as const,
      assetId: asset.id,
    }));
    const capability = {
      ...nativeInputCapabilities(visionSelection),
      maxFiles: 1,
    };
    const resolved = await resolveFileParts(
      parts,
      session.projectId,
      capability,
    );
    expect(resolved.filter((p) => p.type === "image")).toHaveLength(1);
    expect(JSON.stringify(resolved)).toContain("超过本次图片数量或体积限制");
  });
  it.each([
    "text/javascript",
    "application/javascript",
    "application/xml",
    "text/yaml",
    "application/octet-stream",
    "video/mp2t",
  ])(
    "uploads character content as text despite the %s MIME hint",
    async (mime) => {
      const session = agentSessionRuntime.create(executorInput);
      const form = new FormData();
      form.set("projectId", session.projectId);
      form.set(
        "file",
        new File(["const answer = 42;"], "notes.ts", { type: mime }),
      );
      const app = new Hono().route("/assets", runtimeAssetRoutes);
      const response = await app.request("/assets", {
        method: "POST",
        body: form,
      });
      expect(response.status).toBe(201);
      const { asset } = await response.json();
      expect(asset.mediaType).toBe("text/plain");
      const messages = await resolveMediaMessages(
        [
          {
            role: "user",
            content: modelContentParts([{ type: "file", assetId: asset.id }]),
          },
        ],
        selection,
        session.projectId,
      );
      expect(
        (messages[0].content as any[]).every((part) => part.type === "text"),
      ).toBe(true);
    },
  );
  it("retains generated binary media as metadata without passing bytes to a text model", async () => {
    const session = agentSessionRuntime.create(executorInput);
    const bytes = Buffer.alloc(44);
    bytes.write("RIFF");
    bytes.write("WAVE", 8);
    const asset = await createAsset(
      session.projectId,
      "generated.wav",
      bytes,
      "audio/wav",
    );
    const messages = await resolveMediaMessages(
      [
        {
          role: "assistant",
          content: [
            {
              type: "file",
              data: `synax-asset:${asset.id}`,
              mediaType: asset.mediaType,
            },
          ],
        },
      ],
      selection,
      session.projectId,
    );
    const content = messages.flatMap<{ type: string; text?: string }>(
      (message) => (typeof message.content === "string" ? [] : message.content),
    );
    expect(content.every((part) => part.type === "text")).toBe(true);
    expect(
      content.some(
        (part) =>
          part.type === "text" && part.text?.includes("Binary asset retained"),
      ),
    ).toBe(true);
  });
  it("imports an opaque binary only for an explicit tool extension, without model content", async () => {
    const session = agentSessionRuntime.create(executorInput);
    const root = fs.mkdtempSync(
      path.join(process.cwd(), "file-parser-extension-"),
    );
    const file = path.join(root, "opaque.bin");
    fs.writeFileSync(file, Buffer.from([0, 255, 1, 2]));
    const base = {
      sessionId: session.id,
      toolCallId: "extension",
      context: {},
      store: agentRuntimeStore,
    };
    try {
      await expect(
        mediaReadTool.execute({ ...base, args: { path: file } } as any),
      ).rejects.toMatchObject({ code: "UNSUPPORTED_FILE" });
      const imported = await mediaReadTool.execute({
        ...base,
        args: { path: file, assetOnly: true },
      } as any);
      expect(imported.contentParts).toEqual([]);
      expect(
        sessionHasAsset(session.id, (imported.result as any).asset.id),
      ).toBe(true);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
  it.each(["pdf", "docx", "xlsx", "pptx"] as const)(
    "uploads and sends .%s as text to a text-only model",
    async (kind) => {
      const session = agentSessionRuntime.create(executorInput);
      const app = new Hono().route("/assets", runtimeAssetRoutes);
      const form = new FormData();
      form.set("projectId", session.projectId);
      form.set(
        "file",
        new File([new Uint8Array(fixtures[kind])], `sample.${kind}`, {
          type: kind === "pdf" ? "application/pdf" : officeTypes[kind],
        }),
      );
      const response = await app.request("/assets", {
        method: "POST",
        body: form,
      });
      expect(response.status).toBe(201);
      const { asset } = await response.json();
      const parts = [{ type: "file" as const, assetId: asset.id }];
      const messages = await resolveMediaMessages(
        [{ role: "user", content: modelContentParts(parts) }],
        selection,
        session.projectId,
      );
      expect(nativeInputCapabilities(selection).modalities).toEqual(["text"]);
      expect(JSON.stringify(messages)).toContain(`sample.${kind}`);
      expect(JSON.stringify(messages)).not.toContain('"type":"file"');
      expect(JSON.stringify(messages)).not.toContain("base64");
      await bindAssets(session.id, parts, session.projectId);
      const read = await mediaReadTool.execute({
        sessionId: session.id,
        toolCallId: "read",
        args: { assetId: asset.id },
      } as any);
      expect(read.contentParts?.[0]).toMatchObject({ type: "text" });
      expect(JSON.stringify(read.contentParts)).toContain(`sample.${kind}`);
    },
  );
  it("normalizes tool-returned documents", async () => {
    const session = agentSessionRuntime.create(executorInput);
    const imported = await importToolContent(session.projectId, [
      {
        type: "file",
        name: "report.docx",
        mimeType: officeTypes.docx,
        data: fixtures.docx.toString("base64"),
      },
    ]);
    expect(imported[0]).toMatchObject({ type: "file" });
    const resolved = await resolveMediaMessages(
      [{ role: "user", content: modelContentParts(imported) }],
      selection,
      session.projectId,
    );
    expect(JSON.stringify(resolved)).toContain("office.extract");
  });
  it("reads opaque uploads by reference, with bounded bytes and session isolation", async () => {
    const session = agentSessionRuntime.create(executorInput);
    const app = new Hono().route("/assets", runtimeAssetRoutes);
    const form = new FormData();
    form.set("projectId", session.projectId);
    form.set("file", new File([new Uint8Array([0, 255, 1, 2])], "unknown.bin"));
    const response = await app.request("/assets", {
      method: "POST",
      body: form,
    });
    expect(response.status).toBe(201);
    const { asset } = await response.json();
    expect(asset).toMatchObject({
      filename: "unknown.bin",
      mediaType: "application/octet-stream",
      size: 4,
    });
    await bindAssets(session.id, [{ type: "file", assetId: asset.id }], session.projectId);
    const read = (args: Record<string, unknown>, sessionId = session.id) =>
      mediaReadTool.execute({ sessionId, toolId: "media.read", toolCallId: "read", args } as any);
    await expect(read({ assetId: asset.id })).resolves.toMatchObject({
      result: { byteOffset: 0, nextByteOffset: null, encoding: "base64", data: "AP8BAg==" },
    });
    await expect(read({ assetId: asset.id, byteLimit: 2 })).resolves.toMatchObject({
      result: { byteOffset: 0, nextByteOffset: 2, encoding: "base64", data: "AP8=" },
    });
    await expect(read({ assetId: asset.id, byteOffset: 2 })).resolves.toMatchObject({
      result: { byteOffset: 2, nextByteOffset: null, encoding: "base64", data: "AQI=" },
    });
    const unrelated = agentSessionRuntime.create(executorInput);
    await expect(read({ assetId: asset.id, byteLimit: 2 }, unrelated.id)).rejects.toThrow(
      "Asset is not attached to this session.",
    );
  });
  it("retains an empty attachment and reads it as an empty byte page", async () => {
    const session = agentSessionRuntime.create(executorInput);
    const form = new FormData();
    form.set("projectId", session.projectId);
    form.set("file", new File([], "empty.txt", { type: "text/plain" }));
    const response = await runtimeAssetRoutes.request("/", { method: "POST", body: form });
    expect(response.status).toBe(201);
    const { asset } = await response.json();
    expect(asset.size).toBe(0);
    await bindAssets(session.id, [{ type: "file", assetId: asset.id }], session.projectId);
    const read = await mediaReadTool.execute({
      sessionId: session.id,
      runId: null,
      stepId: null,
      toolId: "media.read",
      toolCallId: "read-empty",
      category: "read",
      mutability: "read",
      args: { assetId: asset.id },
    });
    expect(read.result).toMatchObject({ byteOffset: 0, nextByteOffset: null, data: "" });
  });
  it("retains tool-returned PDFs until the consuming model can resolve their visuals", async () => {
    const session = agentSessionRuntime.create(executorInput);
    const imported = await importToolContent(session.projectId, [
      {
        type: "file",
        name: "tool-diagram.pdf",
        mimeType: "application/pdf",
        data: makePdf("Tool context", flowchartDrawing).toString("base64"),
      },
    ]);
    expect(imported[0].type).toBe("file");
    const messages = await resolveMediaMessages(
      [{ role: "user", content: modelContentParts(imported) }],
      visionSelection,
      session.projectId,
    );
    expect(
      (messages[0].content as any[]).some(
        (p) => p.type === "file" && p.mediaType === "image/png",
      ),
    ).toBe(true);
    expect(
      JSON.stringify(
        messages
          .filter((m) => m.role === "user")
          .flatMap((m) =>
            (m.content as any[]).filter((p) => p.type === "text"),
          ),
      ),
    ).toContain("Tool context");
  });
  it.each(["docx", "xlsx", "pptx"] as const)(
    "routes %s embedded visuals through the office.extract reference and media.read",
    async (kind) => {
      const session = agentSessionRuntime.create(executorInput);
      const { createCanvas } = await import("@napi-rs/canvas");
      const canvas = createCanvas(20, 20);
      canvas.getContext("2d").fillRect(0, 0, 20, 20);
      const bytes = officeVisualFixture(kind, await canvas.encode("png"));
      const form = new FormData();
      form.set("projectId", session.projectId);
      form.set(
        "file",
        new File([new Uint8Array(bytes)], `visual.${kind}`, {
          type: officeTypes[kind],
        }),
      );
      const response = await new Hono()
        .route("/assets", runtimeAssetRoutes)
        .request("/assets", { method: "POST", body: form });
      expect(response.status).toBe(201);
      const { asset } = await response.json();
      const parts = [{ type: "file" as const, assetId: asset.id }];
      await bindAssets(session.id, parts, session.projectId);
      
      
      for (const model of [selection, visionSelection]) {
        const messages = await resolveMediaMessages(
          [{ role: "user", content: modelContentParts(parts) }],
          model,
          session.projectId,
        );
        const content = messages[0].content as any[];
        expect(content.every((p) => p.type === "text")).toBe(true);
        expect(JSON.stringify(messages)).toContain("office.extract");
        expect(JSON.stringify(messages)).not.toContain("base64");
      }
      const extracted = await officeExtractTool.execute({
        sessionId: session.id,
        runId: null,
        stepId: null,
        toolCallId: "office-read",
        toolId: "office.extract",
        category: "read",
        mutability: "read",
        args: { assetId: asset.id },
      } as any);
      expect(
        (extracted.contentParts ?? [])
          .filter((part) => part.type === "text")
          .map((part) => (part as { text: string }).text)
          .join("\n"),
      ).toContain(`文件：visual.${kind}`);
      const images = (
        extracted.result as { images: Array<{ assetId: string; mediaType: string }> }
      ).images;
      expect(images).toHaveLength(1);
      expect(images[0].mediaType).toBe("image/png");
      
      expect(sessionHasAsset(session.id, images[0].assetId)).toBe(true);
      const read = await mediaReadTool.execute({
        sessionId: session.id,
        runId: null,
        stepId: null,
        toolCallId: "image-read",
        toolId: "media.read",
        category: "read",
        mutability: "read",
        args: { assetId: images[0].assetId },
      } as any);
      expect(read.contentParts?.[0]).toMatchObject({
        type: "image",
        assetId: images[0].assetId,
      });
    },
  );
  it("turns character files in historical messages into text with no declared media capabilities", async () => {
    const session = agentSessionRuntime.create(executorInput);
    const asset = await createAsset(
      session.projectId,
      "notes.ts",
      Buffer.from("const answer = 42;"),
    );
    const messages = await resolveMediaMessages(
      [
        {
          role: "user",
          content: modelContentParts([{ type: "file", assetId: asset.id }]),
        },
      ],
      { ...selection, modelDef: { id: "text", label: "Text" } },
      session.projectId,
    );
    expect(messages[0].content).toContainEqual({
      type: "text",
      text: "文件：notes.ts\nconst answer = 42;",
    });
    expect(
      (messages[0].content as any[]).every((part) => part.type === "text"),
    ).toBe(true);
  });
  it("reads an image by workspace path and retains the source asset", async () => {
    const session = agentSessionRuntime.create(executorInput);
    const root = fs.mkdtempSync(path.join(process.cwd(), "image-read-"));
    const file = path.join(root, "shot-day.png");
    fs.writeFileSync(
      file,
      Buffer.concat([
        Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
        Buffer.alloc(64),
      ]),
    );
    try {
      const read = await mediaReadTool.execute({
        sessionId: session.id,
        toolCallId: "image-read",
        args: { path: file },
      } as any);
      expect(read.contentParts?.[0]).toMatchObject({ type: "image" });
      expect(
        sessionHasAsset(session.id, (read.result as any).asset.id),
      ).toBe(true);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});

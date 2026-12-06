import fsp from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";


const extract = vi.fn();
const created: Array<{ id: string; filename: string; bytes: number }> = [];
const bound: string[] = [];

const boundParts: Array<{ type: string; assetId: string }> = [];

vi.mock("../file-input/office-parser.js", () => ({
  officeExtractClient: () => ({ extract }),
}));
vi.mock("../session-store.js", () => ({
  agentRuntimeStore: { getSession: () => ({ projectId: "proj-1" }) },
}));
vi.mock("../media-assets.js", () => ({
  createAsset: async (_projectId: string, filename: string, bytes: Buffer) => {
    const id = `asset_${created.length + 1}`;
    created.push({ id, filename, bytes: bytes.byteLength });
    return { id, filename, mediaType: "image/png", size: bytes.byteLength };
  },
  bindAssets: async (_sessionId: string, parts: Array<{ type: string; assetId: string }>) => {
    for (const part of parts) {
      bound.push(part.assetId);
      boundParts.push({ type: part.type, assetId: part.assetId });
    }
  },
  getAsset: () => ({
    id: "asset_src",
    filename: "报表.xlsx",
    mediaType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    size: 10,
    projectId: "proj-1",
  }),
  readAsset: async () => Buffer.from("fake-office-bytes"),
  sessionHasAsset: () => true,
}));
vi.mock("../file-input/registry.js", () => ({ MAX_PARSED_CHARACTERS: 100_000 }));

const { officeExtractTool } = await import("./office-extract.js");

let imagePath: string;
let directory: string;

beforeAll(async () => {
  directory = await fsp.mkdtemp(join(tmpdir(), "synax-office-extract-test-"));
  imagePath = join(directory, "图表-1.png");
  await fsp.writeFile(imagePath, Buffer.from("png-bytes"));
});

afterAll(async () => {
  await fsp.rm(directory, { recursive: true, force: true }).catch(() => undefined);
});

function reset() {
  extract.mockReset();
  created.length = 0;
  bound.length = 0;
  boundParts.length = 0;
}

function run(args: Record<string, unknown>) {
  return officeExtractTool.execute!({
    args,
    sessionId: "s1",
    runId: "r1",
  } as never) as Promise<{
    result: {
      totalCharacters: number;
      nextOffset: number | null;
      images: Array<{ assetId: string; page: number }>;
      warnings: string[];
      source: string;
    };
    contentParts: Array<{ type: string; text: string }>;
  }>;
}

describe("office.extract", () => {
  it("返回文本并把嵌入图片建成会话资产、绑定到会话", async () => {
    reset();
    extract.mockResolvedValue({
      text: "工作表：Sheet1",
      warnings: [],
      images: [
        { path: imagePath, mediaType: "image/png", format: "png", sheet: "Sheet1" },
      ],
    });

    const output = await run({ assetId: "asset_src" });

    expect(output.result.source).toBe("office-rust");
    expect(output.result.totalCharacters).toBe("工作表：Sheet1".length);
    expect(output.result.images).toHaveLength(1);
    expect(output.result.images[0].assetId).toBe("asset_1");
    expect(bound).toEqual(["asset_1"]);
    
    expect(boundParts).toEqual([{ type: "image", assetId: "asset_1" }]);
    
    expect(output.contentParts.map((part) => part.text).join("\n")).toContain(
      "assetId=asset_1",
    );
  });

  it("includeImages=false 时不建资产，只留一条 warning", async () => {
    reset();
    extract.mockResolvedValue({
      text: "正文",
      warnings: [],
      images: [{ path: imagePath, mediaType: "image/png", format: "png" }],
    });

    const output = await run({ assetId: "asset_src", includeImages: false });

    expect(created).toHaveLength(0);
    expect(bound).toHaveLength(0);
    expect(output.result.warnings.join("\n")).toContain("本次未解包");
  });

  it("图片超过 maxImages 时截断并给 warning", async () => {
    reset();
    extract.mockResolvedValue({
      text: "正文",
      warnings: [],
      images: [
        { path: imagePath, mediaType: "image/png", format: "png" },
        { path: imagePath, mediaType: "image/png", format: "png" },
        { path: imagePath, mediaType: "image/png", format: "png" },
      ],
    });

    const output = await run({ assetId: "asset_src", maxImages: 2 });

    expect(output.result.images).toHaveLength(2);
    expect(output.result.warnings.join("\n")).toContain("超过本次上限");
  });

  it("非 Office 类型直接拒绝，不碰 sidecar", async () => {
    reset();
    await expect(run({ path: "notes.md" })).rejects.toThrow("只处理 docx/xlsx/pptx");
    expect(extract).not.toHaveBeenCalled();
  });

  it("文本超出 textLimit 时按页返回并给 nextOffset", async () => {
    reset();
    extract.mockResolvedValue({ text: "x".repeat(5000), warnings: [], images: [] });

    const output = await run({ assetId: "asset_src", textLimit: 1200 });

    expect(output.result.nextOffset).toBe(1000);
    expect(output.result.totalCharacters).toBe(5000);
  });
});

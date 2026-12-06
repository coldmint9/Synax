import net from "node:net";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, describe, expect, it } from "vitest";
import {
  OfficeExtractClient,
  OfficeExtractError,
  decodeOfficeWireMessage,
  encodeOfficeWireMessage,
  type OfficeExtractState,
  type OfficeWireMessage,
} from "../../sidecar/office-client.js";
import {
  extractOfficeDocument,
  shouldFallbackToTs,
  toParsedDocument,
} from "../office-rust.js";

const XLSX =
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";


const servers: Array<{ server: net.Server; root: string; client?: OfficeExtractClient }> = [];

afterEach(async () => {
  for (const entry of servers.splice(0)) {
    entry.client?.close();
    await new Promise<void>((resolve) =>
      entry.server.close(() => {
        rmSync(entry.root, { recursive: true, force: true });
        resolve();
      }),
    );
  }
});

type Received = { message: OfficeWireMessage; requestId: string };

function startSidecar(
  reply: (received: Received) => OfficeWireMessage | undefined,
): Promise<{ socketPath: string; received: Received[]; client: OfficeExtractClient }> {
  const received: Received[] = [];
  const server = net.createServer((socket) => {
    let buffer = Buffer.alloc(0);
    socket.on("data", (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk]);
      while (buffer.length >= 4) {
        const size = buffer.readUInt32BE(0);
        if (buffer.length < size + 4) return;
        const frame = buffer.subarray(4, size + 4);
        buffer = buffer.subarray(size + 4);
        const decoded = decodeOfficeWireMessage(frame);
        const entry: Received = { message: decoded.message, requestId: decoded.requestId };
        received.push(entry);
        const answer = reply(entry);
        if (!answer) continue;
        const body = Buffer.from(
          encodeOfficeWireMessage(
            answer,
            answer.kind === "ready" ? "" : decoded.requestId,
          ),
        );
        const header = Buffer.alloc(4);
        header.writeUInt32BE(body.length);
        socket.write(Buffer.concat([header, body]));
      }
    });
  });
  const root = mkdtempSync(join(tmpdir(), "synax-office-rust-test-"));
  const socketPath = join(root, "runtime.sock");
  const client = new OfficeExtractClient({ socketPath, token: "test-token", timeoutMs: 5_000 });
  servers.push({ server, root, client });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(socketPath, () =>
      resolve({ socketPath, received, client }),
    );
  });
}

function ready(): OfficeWireMessage {
  return { kind: "ready", protocol: "synax.runtime.v2", capabilities: ["office_extract"] };
}

function state(patch: Partial<OfficeExtractState>): OfficeExtractState {
  return {
    requestId: "",
    ok: true,
    text: "",
    warnings: [],
    images: [],
    ...patch,
  };
}

const target = {
  path: "/tmp/synax-upload/sales.xlsx",
  filename: "sales.xlsx",
  mediaType: XLSX,
};

describe("office rust 适配器", () => {
  it("把成功抽取映射成 ParsedDocument，并且只在请求里传路径", async () => {
    const sidecar = await startSidecar(({ message }) =>
      message.kind === "hello"
        ? ready()
        : {
            kind: "state",
            state: state({
              ok: true,
              text: "工作表：数据\nA1: 收入",
              warnings: ["降级读取：隐藏工作表中的图表已跳过"],
              stats: {
                sheets: 1,
                cells: 2,
                slides: 0,
                paragraphs: 0,
                imagesTotal: 2,
                truncated: false,
              },
              images: [
                {
                  path: "/tmp/synax-office/a1.png",
                  mediaType: "image/png",
                  format: "png",
                  alt: "收入趋势图",
                  sheet: "数据",
                  anchor: "A1:C3",
                },
                {
                  path: "/tmp/synax-office/b2.jpg",
                  mediaType: "image/jpeg",
                  format: "jpeg",
                  anchor: "B2",
                },
              ],
            }),
          },
    );

    const document = await extractOfficeDocument(target, { client: sidecar.client });

    expect(document.text).toBe("工作表：数据\nA1: 收入");
    expect(document.warnings).toEqual([
      "降级读取：隐藏工作表中的图表已跳过",
      "文档包含 2 张嵌入图片，本次只返回图片位置，图片字节未加载。",
    ]);
    expect(document.images).toHaveLength(2);
    expect(document.images?.[0]).toMatchObject({
      page: 1,
      mediaType: "image/png",
      bytes: new Uint8Array(0),
    });
    expect(document.images?.[0].context).toContain("工作表 数据，锚点 A1:C3");
    expect(document.images?.[0].context).toContain("图片替代文字：收入趋势图");
    expect(document.images?.[1]).toMatchObject({ page: 2, mediaType: "image/jpeg" });
    expect(document.images?.[1].context).toContain("锚点 B2");

    const request = sidecar.received.find((entry) => entry.message.kind === "request");
    expect(request?.message).toMatchObject({
      kind: "request",
      filename: "sales.xlsx",
      mediaType: XLSX,
      path: "/tmp/synax-upload/sales.xlsx",
    });
  });

  it("sidecar 未启用时抛 Unavailable，并标记可回退 TS 实现", async () => {
    const sidecar = await startSidecar(({ message }) =>
      message.kind === "hello"
        ? ready()
        : {
            kind: "state",
            state: state({
              ok: false,
              error: {
                code: "Unavailable",
                message: "office extraction is disabled in the runtime sidecar",
              },
            }),
          },
    );

    const failure = await extractOfficeDocument(target, { client: sidecar.client }).catch(
      (error: unknown) => error,
    );

    expect(failure).toBeInstanceOf(OfficeExtractError);
    expect(failure).toMatchObject({
      code: "Unavailable",
      filename: "sales.xlsx",
      cancelled: false,
    });
    expect(shouldFallbackToTs(failure)).toBe(true);
  });

  it("超出规模上限时抛 TooLarge，且不回退 TS 实现", async () => {
    const sidecar = await startSidecar(({ message }) =>
      message.kind === "hello"
        ? ready()
        : {
            kind: "state",
            state: state({
              ok: false,
              error: {
                code: "TooLarge",
                message: "extracted text is 20000001 characters, limit is 20000000",
              },
            }),
          },
    );

    const failure = await extractOfficeDocument(target, { client: sidecar.client }).catch(
      (error: unknown) => error,
    );

    expect(failure).toMatchObject({ code: "TooLarge" });
    expect((failure as OfficeExtractError).message).toContain("limit is 20000000");
    expect(shouldFallbackToTs(failure)).toBe(false);
  });

  it("落盘失败时抛 StorageFailed，并标记可回退 TS 实现", async () => {
    const sidecar = await startSidecar(({ message }) =>
      message.kind === "hello"
        ? ready()
        : {
            kind: "state",
            state: state({
              ok: false,
              error: {
                code: "StorageFailed",
                message: "failed to spill extracted text to the temp directory",
              },
            }),
          },
    );

    const failure = await extractOfficeDocument(target, { client: sidecar.client }).catch(
      (error: unknown) => error,
    );

    expect(failure).toBeInstanceOf(OfficeExtractError);
    expect(failure).toMatchObject({ code: "StorageFailed", filename: "sales.xlsx" });
    
    expect(shouldFallbackToTs(failure)).toBe(true);
  });

  it("真实用户错误码保持不回退", () => {
    for (const code of ["Unsupported", "TooLarge", "InvalidRequest"] as const)
      expect(shouldFallbackToTs(new OfficeExtractError(code, "用户错误"))).toBe(false);
  });

  it("读取图片字节后按页数、体积预算裁剪并保留 warning", async () => {
    const document = await toParsedDocument(
      {
        requestId: "req-1",
        text: "第 1 页",
        warnings: [],
        images: [
          { path: "/tmp/a.png", mediaType: "image/png", format: "png" },
          { path: "/tmp/b.png", mediaType: "image/png", format: "png" },
          { path: "/tmp/c.png", mediaType: "image/png", format: "png" },
        ],
      },
      {
        filename: "deck.pptx",
        visual: { maxPages: 2, maxImageBytes: 4, maxTotalBytes: 100 },
        readImageBytes: async (image) => {
          if (image.path === "/tmp/b.png") throw new Error("ENOENT: 图片已过期");
          return new Uint8Array([1, 2, 3]);
        },
      },
    );

    expect(document.images).toEqual([
      {
        page: 1,
        bytes: new Uint8Array([1, 2, 3]),
        mediaType: "image/png",
        context: expect.stringContaining("文件：deck.pptx，文档嵌入图片"),
      },
    ]);
    expect(document.warnings).toEqual([
      "文档嵌入图片超过本次图片数量限制（3 张，仅取前 2 张），请拆分文件后读取。",
      "以下图片未提供给模型识别：第 2 张（ENOENT: 图片已过期）。",
    ]);
  });
});

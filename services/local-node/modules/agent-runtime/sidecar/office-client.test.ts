import net from "node:net";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  OFFICE_TEXT_SPILL_DIR,
  OfficeExtractClient,
  OfficeExtractError,
  decodeOfficeWireMessage,
  encodeOfficeWireMessage,
  type OfficeExtractState,
  type OfficeWireMessage,
} from "./office-client.js";

const XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

const SPILL_DIR = join(tmpdir(), OFFICE_TEXT_SPILL_DIR);

const closers: Array<{ server: net.Server; root: string; client?: OfficeExtractClient }> = [];

afterEach(async () => {
  for (const entry of closers.splice(0)) {
    entry.client?.close();
    await new Promise<void>((resolve) =>
      entry.server.close(() => {
        rmSync(entry.root, { recursive: true, force: true });
        resolve();
      }),
    );
  }
  rmSync(SPILL_DIR, { recursive: true, force: true });
});

type Received = { message: OfficeWireMessage; requestId: string };


function startSidecar(
  reply: (received: Received) => OfficeWireMessage | undefined,
): Promise<{ received: Received[]; client: OfficeExtractClient }> {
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
          encodeOfficeWireMessage(answer, answer.kind === "ready" ? "" : decoded.requestId),
        );
        const header = Buffer.alloc(4);
        header.writeUInt32BE(body.length);
        socket.write(Buffer.concat([header, body]));
      }
    });
  });
  const root = mkdtempSync(join(tmpdir(), "synax-office-client-test-"));
  const socketPath = join(root, "runtime.sock");
  const client = new OfficeExtractClient({ socketPath, token: "test-token", timeoutMs: 5_000 });
  closers.push({ server, root, client });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(socketPath, () => resolve({ received, client }));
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

describe("office 客户端落盘回传", () => {
  it("textPath 存在时异步读回落盘全文，读完删除临时文件", async () => {
    const fullText = `${"工作表：数据\nA1: 收入\n".repeat(3)}合计: 30`;
    let spilledPath = "";
    const sidecar = await startSidecar(({ message, requestId }) => {
      if (message.kind === "hello") return ready();
      mkdirSync(SPILL_DIR, { recursive: true });
      spilledPath = join(SPILL_DIR, `${requestId}.txt`);
      writeFileSync(spilledPath, fullText, "utf8");
      return {
        kind: "state",
        state: state({
          requestId,
          text: "",
          textPath: spilledPath,
          textChars: [...fullText].length,
        }),
      };
    });

    const response = await sidecar.client.extract(target);

    
    expect(response.text).toBe(fullText);
    expect(response).not.toHaveProperty("textPath");
    expect(response.warnings).toEqual([]);
    expect(existsSync(spilledPath)).toBe(false);
  });

  it("落盘文件读不回来时抛 StorageFailed，而不是静默返回空文本", async () => {
    const sidecar = await startSidecar(({ message, requestId }) =>
      message.kind === "hello"
        ? ready()
        : {
            kind: "state",
            state: state({
              requestId,
              text: "",
              textPath: join(SPILL_DIR, `${requestId}-missing.txt`),
              textChars: 1_790_000,
            }),
          },
    );

    const failure = await sidecar.client.extract(target).catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(OfficeExtractError);
    expect(failure).toMatchObject({ code: "StorageFailed", filename: "sales.xlsx", cancelled: false });
    expect((failure as OfficeExtractError).message).toContain("读取失败");
  });

  it("小文本仍走 inline text，不需要读盘", async () => {
    const sidecar = await startSidecar(({ message }) =>
      message.kind === "hello"
        ? ready()
        : { kind: "state", state: state({ text: "工作表：数据\nA1: 收入", textChars: 12 }) },
    );

    const response = await sidecar.client.extract(target);

    expect(response.text).toBe("工作表：数据\nA1: 收入");
    expect(existsSync(SPILL_DIR)).toBe(false);
  });
});

describe("office 帧走共享 codec", () => {
  it("请求、内联响应与落盘响应都能往返", () => {
    const request = decodeOfficeWireMessage(
      encodeOfficeWireMessage(
        {
          kind: "request",
          requestId: "req-1",
          filename: "sales.xlsx",
          mediaType: XLSX,
          path: "/tmp/synax-upload/sales.xlsx",
        },
        "req-1",
      ),
    );
    expect(request.requestId).toBe("req-1");
    expect(request.message).toEqual({
      kind: "request",
      requestId: "req-1",
      filename: "sales.xlsx",
      mediaType: XLSX,
      path: "/tmp/synax-upload/sales.xlsx",
    });

    const spilled = decodeOfficeWireMessage(
      encodeOfficeWireMessage(
        {
          kind: "state",
          state: state({
            requestId: "req-1",
            text: "",
            textPath: "/tmp/synax-office-extract/req-1.txt",
            textChars: 1_790_000,
          }),
        },
        "req-1",
      ),
    );
    expect(spilled.message).toEqual({
      kind: "state",
      state: {
        requestId: "req-1",
        ok: true,
        text: "",
        textPath: "/tmp/synax-office-extract/req-1.txt",
        textChars: 1_790_000,
        warnings: [],
        images: [],
      },
    });

    const inline = decodeOfficeWireMessage(
      encodeOfficeWireMessage({ kind: "error", code: "TooLarge", message: "over limit" }, "req-2"),
    );
    expect(inline.message).toEqual({ kind: "error", code: "TooLarge", message: "over limit" });
  });
});

import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { logger } from "../../../infrastructure/runtime/logger.js";
import {
  OfficeExtractClient,
  OfficeExtractError,
  type OfficeExtractImageRef,
} from "../sidecar/office-client.js";
import { OFFICE_DOCUMENT_TYPES } from "./document-types.js";
import {
  extractOfficeDocument,
  OFFICE_RUST_PARSER_ID,
  shouldFallbackToTs,
  supportsOfficeMediaType,
} from "./office-rust.js";
import {
  fileParser,
  registerFileParser,
  type FileParser,
  type FileParserInput,
  type ParsedDocument,
} from "./registry.js";












const TEMP_PREFIX = "synax-office-input-";

let warnedTsParserMode = false;







export function officeParserMode(): "rust" | "ts" {
  if (process.env.SYNAX_OFFICE_PARSER?.trim().toLowerCase() !== "ts")
    return "rust";
  if (!warnedTsParserMode) {
    warnedTsParserMode = true;
    logger.warn(
      { source: "ts" },
      "[file-input] SYNAX_OFFICE_PARSER=ts 已过时：本次整体退回内置 TS office 解析器，该实现将在下个版本移除",
    );
  }
  return "ts";
}





function tsFallbackEnabled(): boolean {
  return process.env.SYNAX_OFFICE_TS_FALLBACK?.trim() === "1";
}

let cachedClient:
  | { socketPath: string; token: string; client: OfficeExtractClient }
  | undefined;








function officeClient(): OfficeExtractClient {
  const socketPath = process.env.SYNAX_RUNTIME_SIDECAR_SOCKET;
  const token = process.env.SYNAX_RUNTIME_SIDECAR_TOKEN;
  if (!socketPath || !token)
    throw new OfficeExtractError(
      "Unavailable",
      "Rust sidecar 未配置 office 抽取通道。",
    );
  if (
    !cachedClient ||
    cachedClient.socketPath !== socketPath ||
    cachedClient.token !== token
  ) {
    cachedClient?.client.close();
    cachedClient = {
      socketPath,
      token,
      client: new OfficeExtractClient({ socketPath, token }),
    };
  }
  return cachedClient.client;
}




export function officeExtractClient(): OfficeExtractClient {
  return officeClient();
}


function tempFilename(filename: string): string {
  const base = basename(filename.replace(/\\/g, "/")).trim();
  return !base || base === "." || base === ".." ? "document" : base;
}





function inputSignal(input: FileParserInput): AbortSignal | undefined {
  const signal = (input as FileParserInput & { signal?: unknown }).signal;
  return signal instanceof AbortSignal ? signal : undefined;
}


function readSpilledImage(image: OfficeExtractImageRef): Promise<Uint8Array> {
  return readFile(image.path);
}








function textOnlyDocument(document: ParsedDocument): ParsedDocument {
  const count = document.images?.length ?? 0;
  if (!count) return document;
  return {
    text: document.text,
    warnings: [
      ...(document.warnings ?? []),
      `文档包含 ${count} 张嵌入图片，本次未提供给模型识别。`,
    ],
  };
}








async function parseWithRust(input: FileParserInput): Promise<ParsedDocument> {
  const client = officeClient();
  const signal = inputSignal(input);
  const directory = await mkdtemp(join(tmpdir(), TEMP_PREFIX));
  try {
    const file = join(directory, tempFilename(input.filename));
    await writeFile(file, input.bytes);
    const document = await extractOfficeDocument(
      { path: file, filename: input.filename, mediaType: input.mediaType },
      {
        client,
        ...(signal ? { signal } : {}),
        filename: input.filename,
        visual: input.visual,
        
        readImageBytes: input.visual
          ? readSpilledImage
          : async () => new Uint8Array(0),
      },
    );
    return input.visual ? document : textOnlyDocument(document);
  } finally {
    await rm(directory, { recursive: true, force: true }).catch((error) => {
      logger.warn(
        { directory, error },
        "[file-input] office 临时目录清理失败，请检查系统临时目录",
      );
    });
  }
}


function tsParserId(mediaType: string): string | undefined {
  return Object.keys(OFFICE_DOCUMENT_TYPES).find(
    (id) => OFFICE_DOCUMENT_TYPES[id] === mediaType,
  );
}







function fallbackParser(input: FileParserInput): FileParser | undefined {
  const id = tsParserId(input.mediaType);
  return id ? fileParser(id) : undefined;
}


function errorCode(error: unknown): string {
  if (error instanceof OfficeExtractError) return error.code;
  return error instanceof Error ? error.name : "Unknown";
}

async function parse(input: FileParserInput): Promise<string | ParsedDocument> {
  try {
    return await parseWithRust(input);
  } catch (error) {
    const fallback =
      shouldFallbackToTs(error) && tsFallbackEnabled()
        ? fallbackParser(input)
        : undefined;
    if (!fallback) {
      
      logger.error(
        {
          filename: input.filename,
          mediaType: input.mediaType,
          source: "office-rust",
          code: errorCode(error),
          cancelled: error instanceof OfficeExtractError ? error.cancelled : false,
        },
        "[file-input] office 抽取失败：Rust sidecar 不可用，且未启用 TS 回退（内置 TS 解析器已过时）",
      );
      throw error;
    }
    logger.warn(
      {
        filename: input.filename,
        mediaType: input.mediaType,
        source: "ts-fallback",
        code: errorCode(error),
        cancelled: error instanceof OfficeExtractError ? error.cancelled : false,
        fallbackParserId: fallback.id,
      },
      "[file-input] 已启用 SYNAX_OFFICE_TS_FALLBACK，回退到已过时的内置 TS 解析器",
    );
    return fallback.parse(input);
  }
}


export const officeRustParser: FileParser = {
  id: OFFICE_RUST_PARSER_ID,
  supports: (input) => supportsOfficeMediaType(input.mediaType),
  parse,
};

if (officeParserMode() === "rust" && !fileParser(OFFICE_RUST_PARSER_ID))
  registerFileParser(officeRustParser);

import fsp from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { z } from "zod/v4";
import type { RegisteredTool } from "../contracts.js";
import { agentRuntimeStore } from "../session-store.js";
import {
  bindAssets,
  createAsset,
  getAsset,
  readAsset,
  sessionHasAsset,
} from "../media-assets.js";
import { modalityForMime } from "../content-parts.js";
import { requestedLimit } from "../validation/requested-limit.js";
import { MAX_PARSED_CHARACTERS } from "../file-input/registry.js";
import { OFFICE_DOCUMENT_TYPES } from "../file-input/document-types.js";
import { supportsOfficeMediaType } from "../file-input/office-rust.js";
import { officeExtractClient } from "../file-input/office-parser.js";
import { resolveWorkspacePath } from "./workspace.js";
import { logger } from "../../../infrastructure/runtime/logger.js";


const MAX_IMAGES = 20;
const DEFAULT_IMAGES = 10;
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const MAX_TOTAL_IMAGE_BYTES = 20 * 1024 * 1024;

interface ExtractedImage {
  assetId: string;
  page: number;
  mediaType: string;
  bytes: number;
  sheet?: string;
  alt?: string;
}


async function withTempFile<T>(
  filename: string,
  bytes: Uint8Array,
  run: (file: string) => Promise<T>,
): Promise<T> {
  const directory = await fsp.mkdtemp(join(tmpdir(), "synax-office-tool-"));
  try {
    const safe = basename(filename.replace(/\\/g, "/")).trim() || "document";
    const file = join(directory, safe);
    await fsp.writeFile(file, bytes);
    return await run(file);
  } finally {
    await fsp.rm(directory, { recursive: true, force: true }).catch((error) => {
      logger.warn({ directory, error }, "[office.extract] 临时目录清理失败");
    });
  }
}

function mediaTypeForPath(file: string): string | undefined {
  const extension = file.slice(file.lastIndexOf(".") + 1).toLowerCase();
  for (const [kind, mime] of Object.entries(OFFICE_DOCUMENT_TYPES))
    if (kind === extension) return mime;
  return undefined;
}

function imageExtension(format: string): string {
  const clean = format.trim().toLowerCase();
  return /^[a-z0-9]{2,5}$/.test(clean) ? clean : "png";
}

export const officeExtractTool: RegisteredTool = {
  id: "office.extract",
  label: "Extract Office document",
  description: `解析一份 Office 文档（docx/xlsx/pptx），返回文本与文档内嵌图片的会话资产。用户消息里出现形如「附件：xxx.xlsx（…，assetId=…）」的引用时必须先调用本工具读取内容再作答，不要声称看不到附件。图片解包后每张都带 assetId，可直接用 media.read 逐张阅读，再结合文本综合分析。入参二选一：assetId（会话附件）或 path（工作区文件）。文本按 offset/limit 分页；includeImages 默认开启。`,
  category: "read",
  mutability: "read",
  resumeBehavior: "auto",
  internalGate: "none",
  inputSchema: z
    .object({
      assetId: z.string().optional().describe("会话附件 id。与 path 二选一。"),
      path: z.string().optional().describe("工作区内文件路径。与 assetId 二选一。"),
      includeImages: z
        .boolean()
        .optional()
        .describe("是否解包内嵌图片并建成会话资产，默认 true。"),
      maxImages: z
        .number()
        .int()
        .optional()
        .describe(`本次最多解包的图片张数，默认 ${DEFAULT_IMAGES}，上限 ${MAX_IMAGES}。`),
      textOffset: z.number().int().min(0).optional().describe("文本起始字符偏移，默认 0。"),
      textLimit: z
        .number()
        .int()
        .optional()
        .describe(`本次返回的字符数，默认与上限 ${MAX_PARSED_CHARACTERS}。`),
    })
    .refine(
      (value) => Boolean(value.assetId) !== Boolean(value.path),
      "assetId 与 path 必须且只能提供一个。",
    ),
  getPattern(args) {
    return (args as { path?: string })?.path;
  },
  async execute(input) {
    const args = input.args as {
      assetId?: string;
      path?: string;
      includeImages?: boolean;
      maxImages?: number;
      textOffset?: number;
      textLimit?: number;
    };
    const session = agentRuntimeStore.getSession(input.sessionId);
    let filename: string;
    let mediaType: string;

    if (args.assetId) {
      if (!sessionHasAsset(input.sessionId, args.assetId))
        throw new Error("该 asset 不属于当前会话。");
      const asset = getAsset(args.assetId, session.projectId);
      filename = asset.filename;
      mediaType = asset.mediaType;
    } else {
      filename = basename(args.path!);
      mediaType = mediaTypeForPath(filename) ?? "application/octet-stream";
    }
    if (!supportsOfficeMediaType(mediaType))
      throw new Error(
        `office.extract 只处理 docx/xlsx/pptx，收到 ${mediaType}（${filename}）。`,
      );

    const client = officeExtractClient();
    const response = args.assetId
      ? await withTempFile(filename, await readAsset(
          getAsset(args.assetId, session.projectId).id,
          session.projectId,
        ), (file) => client.extract({ path: file, filename, mediaType }))
      : await client.extract({
          path: resolveWorkspacePath(args.path!, input.sessionId),
          filename,
          mediaType,
        });

    const warnings = [...(response.warnings ?? [])];
    const includeImages = args.includeImages !== false;
    const maxImages = Math.min(
      MAX_IMAGES,
      Math.max(0, Math.trunc(args.maxImages ?? DEFAULT_IMAGES)),
    );
    const images: ExtractedImage[] = [];

    if (!includeImages) {
      if (response.images.length)
        warnings.push(
          `文档包含 ${response.images.length} 张嵌入图片，本次未解包（includeImages=false）。`,
        );
    } else {
      let totalBytes = 0;
      for (const [index, reference] of response.images.entries()) {
        if (images.length >= maxImages) {
          warnings.push(
            `嵌入图片超过本次上限（共 ${response.images.length} 张，仅解包前 ${maxImages} 张）。`,
          );
          break;
        }
        if (!reference.path) {
          warnings.push(`第 ${index + 1} 张图片没有落盘路径，已跳过。`);
          continue;
        }
        let bytes: Buffer;
        try {
          bytes = await fsp.readFile(reference.path);
        } catch (error) {
          warnings.push(
            `第 ${index + 1} 张图片读取失败：${
              error instanceof Error ? error.message : String(error)
            }`,
          );
          continue;
        }
        if (
          bytes.byteLength > MAX_IMAGE_BYTES ||
          totalBytes + bytes.byteLength > MAX_TOTAL_IMAGE_BYTES
        ) {
          warnings.push(`第 ${index + 1} 张图片超出体积预算，已跳过。`);
          continue;
        }
        totalBytes += bytes.byteLength;
        const asset = await createAsset(
          session.projectId,
          `${filename}.image-${index + 1}.${imageExtension(reference.format)}`,
          bytes,
        );
        images.push({
          assetId: asset.id,
          page: index + 1,
          mediaType: reference.mediaType,
          bytes: bytes.byteLength,
          ...(reference.sheet ? { sheet: reference.sheet } : {}),
          ...(reference.alt ? { alt: reference.alt } : {}),
        });
      }
      if (images.length)
        
        
        await bindAssets(
          input.sessionId,
          images.map((image) => ({ type: modalityForMime(image.mediaType), assetId: image.assetId })),
          session.projectId,
        );
    }

    const totalCharacters = response.text.length;
    const textOffset = Math.min(
      Math.max(0, Math.trunc(args.textOffset ?? 0)),
      totalCharacters,
    );
    const textLimit = requestedLimit(
      args.textLimit,
      MAX_PARSED_CHARACTERS,
      MAX_PARSED_CHARACTERS,
    );
    const page = response.text.slice(
      textOffset,
      Math.min(totalCharacters, textOffset + Math.max(0, textLimit - 200)),
    );
    const nextOffset =
      textOffset + page.length < totalCharacters ? textOffset + page.length : null;

    const contentParts: Array<{ type: "text"; text: string }> = [
      {
        type: "text",
        text:
          `文件：${filename}（office-rust）\n` +
          (warnings.length ? `${warnings.join("\n")}\n\n` : "") +
          page,
      },
    ];
    for (const image of images) {
      const where = [
        image.sheet ? `工作表 ${image.sheet}` : "",
        image.alt ? `替代文字：${image.alt}` : "",
      ]
        .filter(Boolean)
        .join("，");
      contentParts.push({
        type: "text",
        text: `第 ${image.page} 张嵌入图片${where ? `（${where}）` : ""}，assetId=${image.assetId}。看这张图用 media.read 传该 assetId。`,
      });
    }

    return {
      result: {
        filename,
        mediaType,
        source: "office-rust",
        totalCharacters,
        nextOffset,
        images,
        warnings,
      },
      contentParts,
      displaySummary: `Extracted ${filename}: ${page.length}/${totalCharacters} characters, ${images.length} images`,
      artifacts: [],
    };
  },
};

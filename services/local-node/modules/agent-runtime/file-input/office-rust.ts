import { OFFICE_DOCUMENT_TYPES } from "./document-types.js";
import {
  OfficeExtractError,
  toOfficeExtractError,
  type OfficeExtractErrorCode,
  type OfficeExtractImageRef,
  type OfficeExtractResponse,
  type OfficeExtractTarget,
} from "../sidecar/office-client.js";
import type { ParsedDocument, VisualInputOptions } from "./registry.js";








export const OFFICE_RUST_PARSER_ID = "office-rust";


export interface OfficeRustImageReader {
  (image: OfficeExtractImageRef, index: number): Promise<Uint8Array>;
}

export interface OfficeRustMappingOptions {
  
  filename?: string;
  
  visual?: VisualInputOptions;
  
  readImageBytes?: OfficeRustImageReader;
}


export interface OfficeRustClient {
  extract(
    target: OfficeExtractTarget,
    options?: { signal?: AbortSignal },
  ): Promise<OfficeExtractResponse>;
}


export function supportsOfficeMediaType(mediaType: string): boolean {
  return Object.values(OFFICE_DOCUMENT_TYPES).includes(mediaType);
}

function reasonText(error: unknown): string {
  return (error instanceof Error ? error.message : String(error))
    .split("\n")[0]
    .slice(0, 200);
}

function imageContext(image: OfficeExtractImageRef, filename?: string): string {
  const where = [
    image.sheet ? `工作表 ${image.sheet}` : "",
    image.anchor ? `锚点 ${image.anchor}` : "",
  ]
    .filter(Boolean)
    .join("，");
  const head = filename ? `文件：${filename}，文档嵌入图片` : "文档嵌入图片";
  const alt = image.alt ? `图片替代文字：${image.alt}。` : "";
  return `${head}${where ? `（${where}）` : ""}。${alt}这是独立图片，不是完整页面，未保留裁剪、布局或叠加图形。请结合文档文字分析。`;
}








export async function toParsedDocument(
  response: OfficeExtractResponse,
  options: OfficeRustMappingOptions = {},
): Promise<ParsedDocument> {
  const warnings = [...response.warnings];
  const all = response.images;
  const pageLimit = options.visual
    ? Math.max(0, Math.min(all.length, options.visual.maxPages))
    : all.length;
  const images: NonNullable<ParsedDocument["images"]> = [];
  const omitted: string[] = [];
  let totalBytes = 0;

  for (const [index, image] of all.slice(0, pageLimit).entries()) {
    
    let bytes: Uint8Array = new Uint8Array(0);
    if (options.readImageBytes) {
      try {
        bytes = await options.readImageBytes(image, index);
      } catch (error) {
        
        omitted.push(`第 ${index + 1} 张（${reasonText(error)}）`);
        continue;
      }
      const visual = options.visual;
      if (
        visual &&
        (bytes.length > visual.maxImageBytes ||
          totalBytes + bytes.length > visual.maxTotalBytes)
      ) {
        omitted.push(`第 ${index + 1} 张（体积超限）`);
        continue;
      }
      totalBytes += bytes.length;
    }
    images.push({
      page: index + 1,
      bytes,
      mediaType: image.mediaType,
      context: imageContext(image, options.filename),
    });
  }

  if (all.length && !options.readImageBytes)
    warnings.push(
      `文档包含 ${all.length} 张嵌入图片，本次只返回图片位置，图片字节未加载。`,
    );
  if (all.length > pageLimit)
    warnings.push(
      `文档嵌入图片超过本次图片数量限制（${all.length} 张，仅取前 ${pageLimit} 张），请拆分文件后读取。`,
    );
  if (omitted.length)
    warnings.push(`以下图片未提供给模型识别：${omitted.join("、")}。`);
  if (response.stats?.truncated)
    warnings.push("抽取结果在达到规模上限时被截断，后续内容未包含在本次结果中。");

  return {
    text: response.text,
    ...(images.length ? { images } : {}),
    ...(warnings.length ? { warnings } : {}),
  };
}







export async function extractOfficeDocument(
  target: OfficeExtractTarget,
  deps: { client: OfficeRustClient; signal?: AbortSignal } & OfficeRustMappingOptions,
): Promise<ParsedDocument> {
  if (!supportsOfficeMediaType(target.mediaType))
    throw new OfficeExtractError("Unsupported", `不支持的 mediaType：${target.mediaType}`, {
      filename: target.filename,
    });
  let response: OfficeExtractResponse;
  try {
    response = await deps.client.extract(
      target,
      deps.signal ? { signal: deps.signal } : undefined,
    );
  } catch (error) {
    throw toOfficeExtractError(error, target.filename);
  }
  return toParsedDocument(response, deps);
}













const FALLBACK_CODES: ReadonlySet<OfficeExtractErrorCode> = new Set([
  "Unavailable",
  "ParseFailed",
  "StorageFailed",
]);

export function shouldFallbackToTs(error: unknown): boolean {
  if (error instanceof OfficeExtractError) return FALLBACK_CODES.has(error.code);
  return true;
}

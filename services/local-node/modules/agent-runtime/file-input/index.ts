import "./builtin-parsers.js";

import "./office-parser.js";
import { getAsset, readAsset, createAsset } from "../media-assets.js";
import {
  contentText,
  type RuntimeAsset,
  type RuntimeContentPart,
  type InputCapabilities,
} from "../content-parts.js";
import { AgentRuntimeError } from "../runtime-errors.js";
import {
  isNativeVisual,
  parseFileInput,
  MAX_PARSED_CHARACTERS,
  type ParsedFile,
} from "./registry.js";
import { parsedTextPreview } from "./text-budget.js";
import {
  cacheParsedText,
  cachedParsedText,
  parsedTextKey,
} from "./parsed-cache.js";
export {
  registerFileParser,
  parseFileInput,
  decodeCharacterFile,
  normalizeVisualInput,
} from "./registry.js";
export type {
  FileParser,
  FileParserInput,
  ParsedFile,
  VisualInputOptions,
} from "./registry.js";
const IMAGE_CONTEXT_RESERVE = 4_000;


export async function parseAssetInput(
  asset: RuntimeAsset,
  visual?: import("./registry.js").FileParserInput["visual"],
  loadImage?: import("./registry.js").FileParserInput["loadImage"],
  maxCharacters = MAX_PARSED_CHARACTERS,
): Promise<ParsedFile> {
  const cacheable = visual === undefined;
  const key = parsedTextKey(asset.sha256, asset.filename);
  const cached = cacheable ? cachedParsedText(key) : undefined;
  let parsed: ParsedFile;
  if (cached) {
    parsed = { ...cached };
  } else {
    parsed = await parseFileInput({
      filename: asset.filename,
      mediaType: asset.mediaType,
      bytes: await readAsset(asset.id, asset.projectId),
      visual,
      loadImage,
    });
    
    if (cacheable && !parsed.images?.length)
      cacheParsedText(key, {
        text: parsed.text,
        warnings: parsed.warnings,
        parserId: parsed.parserId,
      });
  }
  return {
    ...parsed,
    text: parsedTextPreview(parsed.text, maxCharacters).text,
  };
}

export async function resolveFileParts(
  parts: RuntimeContentPart[],
  projectId?: string,
  capability?: InputCapabilities,
  loadImage?: import("./registry.js").FileParserInput["loadImage"],
): Promise<RuntimeContentPart[]> {
  const output: RuntimeContentPart[] = [];
  let remainingPages = Math.max(
    0,
    Math.min(10, capability?.maxFiles ?? 10) -
      parts.filter(
        (p) =>
          p.type !== "text" &&
          isNativeVisual(getAsset(p.assetId, projectId).mediaType),
      ).length,
  );
  let remainingBytes = Math.max(
    0,
    (capability?.maxTotalBytes ?? 20 * 1024 * 1024) -
      parts.reduce(
        (sum, p) =>
          sum +
          (p.type !== "text" &&
          isNativeVisual(getAsset(p.assetId, projectId).mediaType)
            ? getAsset(p.assetId, projectId).size
            : 0),
        0,
      ),
  );
  const supportsImages =
    capability?.verified &&
    capability.modalities.includes("image") &&
    (!capability.mediaTypes?.length ||
      capability.mediaTypes.some(
        (type) => type === "image/png" || type === "image/*",
      ));
  let documentParts = parts.filter((part) => {
    if (part.type === "text") return false;
    return !isNativeVisual(getAsset(part.assetId, projectId).mediaType);
  }).length;
  let remainingCharacters = Math.max(
    0,
    MAX_PARSED_CHARACTERS -
      contentText(parts).length -
      (supportsImages ? IMAGE_CONTEXT_RESERVE : 0),
  );
  for (const part of parts) {
    if (part.type === "text") {
      output.push(part);
      continue;
    }
    const asset = getAsset(part.assetId, projectId);
    if (isNativeVisual(asset.mediaType)) {
      output.push(part);
      continue;
    }
    
    remainingCharacters = Math.max(0, remainingCharacters - 1);
    const share = Math.floor(remainingCharacters / documentParts);
    const parsed = await parseAssetInput(
      asset,
      supportsImages
        ? {
            maxPages: remainingPages,
            maxImageBytes: capability.maxFileBytes,
            maxTotalBytes: remainingBytes,
          }
        : undefined,
      loadImage,
      share,
    );
    remainingCharacters = Math.max(0, remainingCharacters - parsed.text.length);
    documentParts--;
    output.push({
      type: "text",
      text: parsed.text,
      attachmentName: asset.filename,
    });
    for (const image of parsed.images ?? []) {
      const rendered = await createAsset(
        asset.projectId,
        `${asset.filename}.page-${image.page}.png`,
        Buffer.from(image.bytes),
        image.mediaType,
      );
      output.push({
        type: "text",
        text: image.context ?? `文件：${asset.filename}，第 ${image.page} 页完整页面图像。请结合该页文字和前后文分析图片、流程图及其关系。`,
      });
      output.push({ type: "image", assetId: rendered.id, detail: "high" });
      remainingPages--;
      remainingBytes -= image.bytes.length;
    }
  }
  if (contentText(output).length > MAX_PARSED_CHARACTERS)
    throw new AgentRuntimeError(
      `输入及文件解析文字合计超过 ${MAX_PARSED_CHARACTERS} 字符，请拆分后发送。`,
      "FILE_TEXT_TOO_LARGE",
      413,
    );
  return output;
}

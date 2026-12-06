import { existsSync } from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { resolvePythonRuntime } from "../../../infrastructure/runtime/python-runtime.js";
import { runtimeAsset } from "../../../infrastructure/runtime/runtime-paths.js";
import { runCommand } from "../tools/exec-async.js";


export const HEIC_MEDIA_TYPE = "image/heic";


const MAX_JPEG_BYTES = 20 * 1024 * 1024;
const DECODE_TIMEOUT_MS = 60_000;

const CACHE_LIMIT = 32;

export interface HeicDecode {
  
  jpeg?: Buffer;
  
  reason?: string;
}

const cache = new Map<string, Promise<HeicDecode>>();

export function isHeicImage(mediaType: string | undefined): boolean {
  return mediaType === HEIC_MEDIA_TYPE;
}


export function clearHeicDecodeCache(): void {
  cache.clear();
}











export function decodeHeicToJpeg(
  bytes: Uint8Array,
  cacheKey: string,
): Promise<HeicDecode> {
  const cached = cache.get(cacheKey);
  if (cached) return cached;
  const pending = decode(bytes);
  cache.set(cacheKey, pending);
  while (cache.size > CACHE_LIMIT) cache.delete(cache.keys().next().value!);
  return pending;
}

async function decode(bytes: Uint8Array): Promise<HeicDecode> {
  const workDir = await fsp.mkdtemp(path.join(os.tmpdir(), "synax-heic-"));
  try {
    const source = path.join(workDir, "source.heic");
    const target = path.join(workDir, "still.jpg");
    await fsp.writeFile(source, bytes);
    const reasons: string[] = [];
    for (const attempt of [decodeWithBundledFfmpeg, decodeWithSips]) {
      const outcome = await attempt(source, target);
      if (outcome.jpeg) return outcome;
      if (outcome.reason) reasons.push(outcome.reason);
    }
    return { reason: reasons.join("; ") || "no HEIC decoder is available" };
  } finally {
    await fsp.rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
}

interface DecodeReply {
  ok?: boolean;
  error?: { code?: string; message?: string };
}

function parseReply(stdout: string): DecodeReply | undefined {
  const line = stdout
    .split("\n")
    .map((item) => item.trim())
    .filter(Boolean)
    .pop();
  if (!line) return undefined;
  try {
    return JSON.parse(line) as DecodeReply;
  } catch {
    return undefined;
  }
}


async function readJpeg(target: string): Promise<HeicDecode | undefined> {
  const stat = await fsp.stat(target).catch(() => undefined);
  if (!stat?.isFile() || !stat.size || stat.size > MAX_JPEG_BYTES) return undefined;
  const bytes = await fsp.readFile(target);
  return bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff
    ? { jpeg: bytes }
    : undefined;
}

async function decodeWithBundledFfmpeg(
  source: string,
  target: string,
): Promise<HeicDecode> {
  const python = resolvePythonRuntime();
  if (!python)
    return {
      reason:
        "the bundled Python runtime is missing, so the bundled ffmpeg cannot decode HEIC",
    };
  const script = runtimeAsset(
    import.meta.url,
    "heic-to-jpeg.py",
    "image-input/heic-to-jpeg.py",
  );
  if (!existsSync(script))
    return { reason: `the HEIC decoder helper is missing: ${script}` };
  const result = await runCommand(python, ["-I", "-B", "-X", "utf8", script], {
    env: {},
    inheritEnv: false,
    timeoutMs: DECODE_TIMEOUT_MS,
    maxBufferBytes: 64 * 1024,
    stdin: JSON.stringify({ src: source, out: target }),
  });
  if (result.error)
    return { reason: `the HEIC decoder could not start: ${result.error.message}` };
  if (result.timedOut)
    return { reason: "HEIC decoding exceeded its time limit" };
  const reply = parseReply(result.stdout ?? "");
  if (reply?.ok)
    return (await readJpeg(target)) ?? {
      reason: "the bundled ffmpeg produced no readable JPEG",
    };
  const detail =
    reply?.error?.message ??
    (result.stderr ?? "").trim().split("\n").filter(Boolean).pop();
  return { reason: detail || "HEIC decoding failed" };
}

async function decodeWithSips(source: string, target: string): Promise<HeicDecode> {
  const sips = "/usr/bin/sips";
  if (process.platform !== "darwin" || !existsSync(sips))
    return { reason: "no system HEIC decoder on this platform" };
  const result = await runCommand(
    sips,
    ["-s", "format", "jpeg", source, "--out", target],
    { timeoutMs: DECODE_TIMEOUT_MS, maxBufferBytes: 64 * 1024 },
  );
  if (result.error)
    return { reason: `sips could not start: ${result.error.message}` };
  if (result.status !== 0)
    return {
      reason:
        (result.stderr ?? "").trim() || "sips could not decode this HEIC file",
    };
  return (
    (await readJpeg(target)) ?? { reason: "sips produced no readable JPEG" }
  );
}

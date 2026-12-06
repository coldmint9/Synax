








export interface CharacterDecodeOptions {
  
  mediaType?: string;
  
  filename?: string;
}


const TEXT_MEDIA_TYPE =
  /^(?:text\/|application\/(?:json|xml|x-ndjson|ld\+json|javascript|ecmascript|yaml|x-yaml|toml|sql|graphql|rtf))/i;


const TEXT_EXTENSION =
  /\.(?:txt|text|log|md|markdown|csv|tsv|json|jsonl|ndjson|xml|ya?ml|toml|ini|conf|cfg|env|properties|sql|diff|patch|srt|vtt|rst|tex|html?|css|scss|less|jsx?|tsx?|vue|svelte|py|rb|go|rs|java|kt|kts|cs|c|h|cc|cpp|hpp|swift|php|sh|bash|zsh|fish|bat|cmd|ps1|gradle|lua|pl|r|dart|ex|exs|erl|hs|clj|scala|groovy)$/i;








const LEGACY_ENCODINGS = ["gb18030"] as const;


const BINARY_CONTROL = /[\u0001-\u0008\u000b\u000e-\u001f\u007f]/;

const ANSI_ESCAPE =
  /\u001b\[[0-9;?]*[ -/]*[@-~]|\u001b\][^\u0007]*(?:\u0007|\u001b\\)|\u001b[@-Z\\-_]/g;

const IMPLAUSIBLE = /[\ue000-\uf8ff\ufffd\ufffe\uffff]/g;


export function looksLikeTextFile(
  options?: CharacterDecodeOptions,
): boolean {
  if (!options) return false;
  return (
    Boolean(
      options.mediaType && TEXT_MEDIA_TYPE.test(options.mediaType.trim()),
    ) ||
    Boolean(options.filename && TEXT_EXTENSION.test(options.filename.trim()))
  );
}

function normalizeCharacterText(text: string): string | undefined {
  const body = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const readable = body.includes("\u001b")
    ? body.replace(ANSI_ESCAPE, "").replaceAll("\u001b", "")
    : body;
  if (readable.includes("\u0000") || BINARY_CONTROL.test(readable))
    return undefined;
  return readable;
}

function decodeStrict(
  bytes: Uint8Array,
  encoding: string,
): string | undefined {
  try {
    return normalizeCharacterText(
      new TextDecoder(encoding, { fatal: true }).decode(bytes),
    );
  } catch {
    return undefined;
  }
}


function withoutIncompleteUtf8Tail(bytes: Uint8Array): Uint8Array | undefined {
  for (let start = Math.max(0, bytes.length - 3); start < bytes.length; start++) {
    const lead = bytes[start]!;
    if (lead < 0xc2 || lead > 0xf4) continue;
    const needed = lead >= 0xf0 ? 4 : lead >= 0xe0 ? 3 : 2;
    if (bytes.length - start >= needed) continue;
    if (bytes.subarray(start + 1).every((byte) => (byte & 0xc0) === 0x80))
      return bytes.subarray(0, start);
  }
  return undefined;
}

function plausibleLegacyText(text: string): boolean {
  const implausible = text.match(IMPLAUSIBLE)?.length ?? 0;
  return implausible === 0 || implausible / text.length <= 0.02;
}

function decodeLegacy(bytes: Uint8Array, encoding: string): string | undefined {
  const full = decodeStrict(bytes, encoding);
  if (full !== undefined) return full;
  
  return bytes.length > 1
    ? decodeStrict(bytes.subarray(0, bytes.length - 1), encoding)
    : undefined;
}






export function decodeCharacterFile(
  bytes: Uint8Array,
  options?: CharacterDecodeOptions,
): string | undefined {
  const utf16 =
    bytes[0] === 0xff && bytes[1] === 0xfe
      ? "utf-16le"
      : bytes[0] === 0xfe && bytes[1] === 0xff
        ? "utf-16be"
        : undefined;
  if (utf16) return decodeStrict(bytes, utf16);
  const utf8 = decodeStrict(bytes, "utf-8");
  if (utf8 !== undefined) return utf8;
  
  const prefix = withoutIncompleteUtf8Tail(bytes);
  const repaired = prefix ? decodeStrict(prefix, "utf-8") : undefined;
  if (repaired !== undefined) return repaired;
  if (!looksLikeTextFile(options)) return undefined;
  for (const encoding of LEGACY_ENCODINGS) {
    const text = decodeLegacy(bytes, encoding);
    if (text !== undefined && plausibleLegacyText(text)) return text;
  }
  return undefined;
}

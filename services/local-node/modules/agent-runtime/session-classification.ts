






export const SESSION_INTENT_CATEGORY_KEY = "intentCategory";


export const INTENT_CATEGORY_MIN_CHARS = 2;
export const INTENT_CATEGORY_MAX_CHARS = 10;





const EMPTY_CLASSIFICATION_VALUES = new Set([
  "",
  "none",
  "null",
  "n/a",
  "na",
  "undefined",
  "unknown",
  "无",
  "未知",
  "未分类",
  "其他",
]);

const EDGE_QUOTES = /^["'`「『【〈《(（]+|["'`」』】〉》)）]+$/gu;
const TRAILING_PUNCTUATION = /[。，、；：!?！？.,;:]+$/u;

function isMeaningful(value: string): boolean {
  return (
    Boolean(value) && !EMPTY_CLASSIFICATION_VALUES.has(value.toLocaleLowerCase())
  );
}

function stripModelDecoration(raw: string): string {
  return raw
    .replace(/\s+/g, " ")
    .trim()
    .replace(EDGE_QUOTES, "")
    .replace(TRAILING_PUNCTUATION, "")
    .trim();
}








export function normalizeIntentCategory(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const value = stripModelDecoration(raw);
  if (!isMeaningful(value)) return null;
  if (!/[\p{L}\p{N}]/u.test(value)) return null;
  const length = [...value].length;
  if (length < INTENT_CATEGORY_MIN_CHARS || length > INTENT_CATEGORY_MAX_CHARS)
    return null;
  return value;
}

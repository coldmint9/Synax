import type { MemoryRecord } from './contracts.js';








export const DISTILLED_MEMORY_MAX_TITLE_CHARS = 80;
export const DISTILLED_MEMORY_MAX_CONTENT_CHARS = 240;

const GENERIC_TITLES = new Set(['结论', '经验', '修复结果', 'result', 'conclusion']);
const CONNECTIVE_PREFIX = /^(?:所以|因此|但是|但|另外|此外|然后|并且|以及)(?:[\p{L}\p{N}，,：:。\s]|$)/u;









const SPECIFIC_DETAIL: readonly RegExp[] = [
  /https?:\/\//i,
  /\]\([^)]*\)/,
  /#L\d+/,
  /`[^`]+`/,
  /[\w.-]+\/[\w.-]+\/[\w./-]+/,
  /\b[\w-]+\.(?:tsx?|jsx?|mjs|cjs|json|md|css|rs|py|java|vue|ya?ml|toml|sh|html|sql|lock)\b/i,
  /\b20\d{2}[-/.年]\d{1,2}/,
  /\b(?:ars|run|msg|stp|mem|ws|work|plan|asset)_[A-Za-z0-9-]{6,}/,
];


const TRANSIENT_STATE =
  /尚未|未实现|未验证|未做|暂未|还没|目前只是|本次|当前会话|这次改动|已通过|已实施|已修复|\bpassed\b|\bnot yet\b|\bcurrently\b|\bthis session\b/i;


export function isGeneralGuidanceText(value: string): boolean {
  if (SPECIFIC_DETAIL.some((pattern) => pattern.test(value))) return false;
  return !TRANSIENT_STATE.test(value);
}

export function isMemoryTextQualityEligible(
  value: string,
  role: 'title' | 'content',
): boolean {
  if (!value || /[\r\n]/u.test(value)) return false;
  if (/^(?:[-*•]\s+|\||#{1,6}\s)/u.test(value)) return false;
  if (/[：:]\s*$/u.test(value) || CONNECTIVE_PREFIX.test(value)) return false;
  if (/…|\.{3,}/u.test(value)) return false;
  if (role === 'title' && GENERIC_TITLES.has(value.toLocaleLowerCase())) return false;
  return isGeneralGuidanceText(value);
}





export function isMemoryRetrievalEligible(record: MemoryRecord): boolean {
  return record.origin.source !== 'distilled';
}

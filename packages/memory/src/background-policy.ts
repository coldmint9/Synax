import {
  BackgroundError,
  type BackgroundChange,
  type BackgroundContent,
  type BackgroundMemberSource,
} from './background-contracts.js';
import { SECRET_PATTERNS } from './write.js';

export const BACKGROUND_ENTRY_LIMIT = 40;
export const BACKGROUND_PENDING_LIMIT = 40;

const SENSITIVE_PATTERNS = [
  ...SECRET_PATTERNS,
  /\b(?:api[ _-]?key|secret|access[ _-]?token|client[ _-]?secret|token)\s*[:=]\s*[^\s,;]{8,}/i,
  /\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/,
  /\b(?:github_pat_|glpat-|xox[baprs]-|sk_(?:live|test)_)[A-Za-z0-9_-]{10,}/,
  /(?<!\d)(?:\+?86[ -]?)?1[3-9]\d(?:[ -]?\d){8}(?!\d)/,
  /(?<!\d)(?:\+1[ .-]?)?(?:\(\d{3}\)[ .-]?|\d{3}[ .-])\d{3}[ .-]?\d{4}(?!\d)/,
  /(?:手机(?:号码|号)?|电话|phone|mobile)\s*[:：=]\s*\+?[\d() .-]{7,}/i,
  /(?:收件地址|私人地址|家庭住址|住址|邮寄地址|shipping address|mailing address|home address)\s*[:：=]\s*\S+/i,
  /\b\d+[A-Za-z]?\s+[\w. -]+\s+(?:street|st|avenue|ave|road|rd|lane|ln|drive|dr|boulevard|blvd)\b/i,
  /[\p{Script=Han}]{2,}(?:路|街|巷|道)\s*\d+\s*号/u,
];

export function validateBackgroundId(value: unknown, name: string): string {
  if (typeof value !== 'string' || !value.trim() || value.length > 256 || /[\u0000-\u001f]/.test(value)) {
    throw new BackgroundError('invalid', `Invalid ${name}.`);
  }
  return value;
}

function textField(value: unknown, field: string, limit: number): string {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!text || text.length > limit * 2 || [...text].length > limit) {
    throw new BackgroundError('invalid', `${field} must contain between 1 and ${limit} characters.`);
  }
  if (SENSITIVE_PATTERNS.some((pattern) => pattern.test(text.normalize('NFKC')))) {
    throw new BackgroundError('invalid', `${field} may contain private information or credentials.`);
  }
  return text;
}

function validateContent(content: BackgroundContent): BackgroundContent {
  if (!content || typeof content !== 'object') {
    throw new BackgroundError('invalid', 'Background content is required.');
  }
  const { reviewAfter } = content;
  if (reviewAfter !== undefined) {
    const date = new Date(typeof reviewAfter === 'string' ? reviewAfter : NaN);
    if (typeof reviewAfter !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(reviewAfter)
      || Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== reviewAfter) {
      throw new BackgroundError('invalid', 'Review date must be a valid YYYY-MM-DD date.');
    }
  }
  return {
    title: textField(content.title, 'Title', 40),
    gist: textField(content.gist, 'Summary', 80),
    body: textField(content.body, 'Body', 1500),
    ...(reviewAfter === undefined ? {} : { reviewAfter }),
  };
}

export function validateBackgroundChange(change: BackgroundChange): BackgroundChange {
  if (change?.kind === 'create') return { kind: 'create', content: validateContent(change.content) };
  if (change?.kind !== 'update' && change?.kind !== 'remove') {
    throw new BackgroundError('invalid', 'Invalid background change.');
  }
  const entryId = validateBackgroundId(change.entryId, 'entry ID');
  const { expectedRevision } = change;
  if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 1) {
    throw new BackgroundError('invalid', 'Expected revision must be a positive integer.');
  }
  return change.kind === 'update'
    ? { kind: 'update', entryId, expectedRevision, content: validateContent(change.content) }
    : { kind: 'remove', entryId, expectedRevision };
}

export function validateBackgroundSource(source: BackgroundMemberSource): BackgroundMemberSource {
  if (source?.kind !== 'member' || !Number.isSafeInteger(source.seq) || source.seq < 1) {
    throw new BackgroundError('invalid', 'Invalid member message source.');
  }
  return {
    kind: 'member',
    agentId: validateBackgroundId(source.agentId, 'member ID'),
    channelId: validateBackgroundId(source.channelId, 'channel ID'),
    seq: source.seq,
    messageId: validateBackgroundId(source.messageId, 'message ID'),
  };
}

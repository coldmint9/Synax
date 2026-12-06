












export const SANITIZER_VERSION = 1;
export const SANITIZE_MAX_CHARS = 20_000;

export interface SanitizeOptions {
  
  internalDomains?: readonly string[];
  
  customerTerms?: readonly string[];
}

export type SanitizeResult =
  | { ok: true; text: string; redactions: Record<string, number> }
  | { ok: false; reasons: string[] };

interface Rule {
  id: string;
  pattern: RegExp;
}

const BLOCKING_RULES: readonly Rule[] = [
  { id: 'private-key', pattern: /-----BEGIN [A-Z ]*PRIVATE KEY-----/ },
  { id: 'aws-key', pattern: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/ },
  { id: 'github-token', pattern: /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/ },
  { id: 'gitlab-token', pattern: /\bglpat-[A-Za-z0-9_-]{16,}\b/ },
  { id: 'api-key', pattern: /\b(?:sk|pk|rk)-[A-Za-z0-9_-]{16,}\b/ },
  { id: 'slack-token', pattern: /\bxox[abprs]-[A-Za-z0-9-]{10,}\b/ },
  { id: 'google-key', pattern: /\bAIza[0-9A-Za-z_-]{35}\b/ },
  { id: 'jwt', pattern: /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/ },
  { id: 'bearer', pattern: /\bBearer\s+[A-Za-z0-9._~+/-]{12,}=*/i },
  {
    id: 'secret-assignment',
    pattern: /(?:password|passwd|pwd|secret|token|api[_-]?key|access[_-]?key|client[_-]?secret|密码|口令|密钥|令牌)\s*["']?\s*[:=：]\s*["']?[^\s"'，。]{4,}/i,
  },
  { id: 'url-credentials', pattern: /\b[a-z][a-z0-9+.-]*:\/\/[^\s/:@]+:[^\s/@]+@/i },
  { id: 'id-number', pattern: /(?<![\dA-Za-z])\d{6}(?:19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\d{3}[\dXx](?![\dA-Za-z])/ },
];


const HIGH_ENTROPY = /[A-Za-z0-9+/_=.-]{32,}/g;

function looksLikeSecret(token: string): boolean {
  if (/^[0-9a-f]+$/i.test(token) && token.length <= 64) return false; 
  
  const segments = token.split(/[-_.]/);
  if (segments.length > 1 && segments.every((segment) => segment.length <= 16)) return false;
  const classes = [/[a-z]/, /[A-Z]/, /\d/].filter((re) => re.test(token)).length;
  if (classes >= 3) return true;
  return classes === 2 && /\d/.test(token) && !/[-_.]/.test(token) && token.length >= 40;
}

function luhn(digits: string): boolean {
  let sum = 0;
  let double = false;
  for (let index = digits.length - 1; index >= 0; index -= 1) {
    let value = Number(digits[index]);
    if (double) {
      value *= 2;
      if (value > 9) value -= 9;
    }
    sum += value;
    double = !double;
  }
  return sum % 10 === 0;
}

const CARD_CANDIDATE = /(?<!\d)(?:\d[ -]?){13,19}(?!\d)/g;

function hasCardNumber(text: string): boolean {
  for (const match of text.matchAll(CARD_CANDIDATE)) {
    const digits = match[0].replace(/\D/g, '');
    if (digits.length >= 13 && digits.length <= 19 && luhn(digits)) return true;
  }
  return false;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function blockingReasons(text: string, options: SanitizeOptions): string[] {
  const reasons = new Set<string>();
  for (const rule of BLOCKING_RULES) if (rule.pattern.test(text)) reasons.add(rule.id);
  if (hasCardNumber(text)) reasons.add('card-number');
  for (const match of text.matchAll(HIGH_ENTROPY)) {
    if (looksLikeSecret(match[0])) {
      reasons.add('uncertain-token');
      break;
    }
  }
  for (const term of options.customerTerms ?? []) {
    const trimmed = term.trim();
    if (trimmed && new RegExp(escapeRegExp(trimmed), 'i').test(text)) {
      reasons.add('customer-term');
      break;
    }
  }
  return [...reasons];
}

const DEFAULT_INTERNAL_SUFFIXES = [
  'internal', 'intra', 'intranet', 'corp', 'lan', 'local', 'localdomain', 'svc', 'cluster.local', 'home.arpa',
];

function redactingRules(options: SanitizeOptions): Rule[] {
  const suffixes = [...DEFAULT_INTERNAL_SUFFIXES, ...(options.internalDomains ?? [])]
    .map((suffix) => suffix.trim().replace(/^\.+/, ''))
    .filter(Boolean)
    .map(escapeRegExp);
  const host = `(?:[a-z0-9-]+\\.)+(?:${suffixes.join('|')})`;
  return [
    
    { id: 'internal-url', pattern: new RegExp(`\\b[a-z][a-z0-9+.-]*://${host}(?::\\d+)?[^\\s"'<>)\\]]*`, 'gi') },
    { id: 'file-url', pattern: /\bfile:\/\/[^\s"'<>)\]]+/gi },
    { id: 'internal-host', pattern: new RegExp(`\\b${host}\\b`, 'gi') },
    { id: 'email', pattern: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g },
    { id: 'ip-address', pattern: /\b(?:25[0-5]|2[0-4]\d|1?\d?\d)(?:\.(?:25[0-5]|2[0-4]\d|1?\d?\d)){3}(?::\d+)?\b/g },
    { id: 'absolute-path', pattern: /(?:^|(?<=[\s(`'"=:]))\/(?:Users|home|root|var|opt|tmp|private|Volumes|mnt|srv|data|etc|workspace|usr)\/[^\s`'"<>)\]，。；]+/g },
    { id: 'absolute-path', pattern: /\b[A-Za-z]:\\[^\s`'"<>)\]，。；]+/g },
    { id: 'home-path', pattern: /(?:^|(?<=[\s(`'"=:]))~\/[^\s`'"<>)\]，。；]+/g },
    { id: 'phone', pattern: /(?<!\d)(?:\+?86[- ]?)?1[3-9]\d{9}(?!\d)/g },
    { id: 'account', pattern: /(?:账号|帐号|用户名|工号|account|username|user)\s*[:=：]\s*[^\s，。；,;]+/gi },
  ];
}

const PLACEHOLDER: Record<string, string> = {
  'internal-url': '<内部地址>',
  'file-url': '<路径>',
  'internal-host': '<内部地址>',
  email: '<邮箱>',
  'ip-address': '<内部地址>',
  'absolute-path': '<路径>',
  'home-path': '<路径>',
  phone: '<手机号>',
  account: '<账号>',
};

export function sanitizeText(input: string, options: SanitizeOptions = {}): SanitizeResult {
  const text = String(input ?? '');
  if (text.length > SANITIZE_MAX_CHARS) return { ok: false, reasons: ['too-long'] };
  const blocked = blockingReasons(text, options);
  if (blocked.length) return { ok: false, reasons: blocked };

  const rules = redactingRules(options);
  const redactions: Record<string, number> = {};
  let output = text;
  for (const rule of rules) {
    output = output.replace(rule.pattern, () => {
      redactions[rule.id] = (redactions[rule.id] ?? 0) + 1;
      return PLACEHOLDER[rule.id] ?? '<已移除>';
    });
  }

  
  
  const residue = blockingReasons(output, options);
  for (const rule of rules) {
    rule.pattern.lastIndex = 0;
    if (rule.pattern.test(output)) residue.push(`residue:${rule.id}`);
    rule.pattern.lastIndex = 0;
  }
  if (residue.length) return { ok: false, reasons: [...new Set(residue)] };
  return { ok: true, text: output, redactions };
}


export function sanitizeFields<K extends string>(
  fields: Record<K, string>,
  options: SanitizeOptions = {},
): { ok: true; fields: Record<K, string>; redactions: Record<string, number> } | { ok: false; reasons: string[] } {
  const out = {} as Record<K, string>;
  const redactions: Record<string, number> = {};
  const reasons = new Set<string>();
  for (const key of Object.keys(fields) as K[]) {
    const result = sanitizeText(fields[key], options);
    if (!result.ok) {
      for (const reason of result.reasons) reasons.add(reason);
      continue;
    }
    out[key] = result.text;
    for (const [rule, count] of Object.entries(result.redactions)) {
      redactions[rule] = (redactions[rule] ?? 0) + count;
    }
  }
  if (reasons.size) return { ok: false, reasons: [...reasons] };
  return { ok: true, fields: out, redactions };
}

#!/usr/bin/env node











import path from 'node:path';
import { loopbackOrigin, readTokenFile, requestHost } from '../shared/host-request.mjs';
import { serveTools } from '../shared/stdio-tools.mjs';

const ROOT = '/api/terminal-use/sessions';

const HOST_TIMEOUT_MS = 130_000;

const MAX_DATA_BYTES = 8 * 1024;
const MAX_COMMAND_CHARS = 8000;
const RUN_TIMEOUT = { min: 1_000, max: 300_000 };
const WAIT_TIMEOUT_MAX_MS = 120_000;
const SLOT_PATTERN = '^slot_[a-z0-9]{8}$';

const SLOT_PLACEHOLDER = '{{secret:slot_xxxxxxxx}}';

const TRANSPORTS = ['local-shell', 'program', 'container', 'wsl', 'ssh', 'service'];
const SECRET_KINDS = ['password', 'passphrase', 'otp'];

class ToolError extends Error {
  constructor(code, message, details) {
    super(message);
    this.name = 'ToolError';
    this.code = code;
    if (details && typeof details === 'object') this.details = details;
  }
}

const invalid = message => new ToolError('INVALID_ARGUMENT', message);

function env(name) {
  const value = process.env[name];
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}


function resolveOrigin() {
  return loopbackOrigin(env('SYNAX_TERMINAL_USE_HOST_ORIGIN') ?? env('SYNAX_TERMINAL_HOST_ORIGIN'));
}

function resolveToken() {
  const inline = env('SYNAX_TERMINAL_USE_TOKEN');
  if (inline) return inline;
  const dataRoot = env('SYNAX_DATA_ROOT');
  return dataRoot ? readTokenFile(path.join(dataRoot, 'runtime-access-token')) : undefined;
}





async function host(signal, method, route, body, { mutating }) {
  const origin = resolveOrigin();
  if (!origin) throw new ToolError('TERMINAL_HOST_UNAVAILABLE', '可视化终端本地服务不可用，请启动应用后重试。');
  const token = resolveToken();
  if (!token) throw new ToolError('TERMINAL_AUTH_UNAVAILABLE', '无法读取本地服务凭据，请重启应用后重试。');
  const sessionId = env('SYNAX_MCP_SESSION_ID');
  if (!sessionId) throw new ToolError('TERMINAL_SESSION_UNBOUND', '请从 Synax 会话挂载可视化终端服务。');
  let response;
  try {
    response = await requestHost(origin, token, ROOT + route, { method, body, signal, sessionId }, HOST_TIMEOUT_MS);
  } catch (error) {
    if (mutating)
      throw new ToolError('TERMINAL_OUTCOME_UNKNOWN', '未收到终端操作结果。请先用 terminal_info 或 terminal_read 确认状态，再决定是否重试。');
    throw new ToolError('TERMINAL_HOST_UNAVAILABLE', `可视化终端本地服务请求失败：${error?.message ?? error}`);
  }
  let payload = null;
  try {
    payload = await response.json();
  } catch {
    payload = null;
  }
  if (!response.ok) {
    throw new ToolError(
      typeof payload?.code === 'string' ? payload.code : `HTTP_${response.status}`,
      typeof payload?.error === 'string' ? payload.error : response.statusText || `HTTP ${response.status}`,
      payload?.details,
    );
  }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload))
    throw new ToolError('TERMINAL_RESPONSE_INVALID', '可视化终端返回了无法解析的数据。');
  return payload;
}



function present(args, key) {
  return args[key] !== undefined && args[key] !== null;
}

function text(args, key, { min = 1, max, maxBytes, pattern, required = false } = {}) {
  if (!present(args, key)) {
    if (required) throw invalid(`缺少参数 ${key}。`);
    return undefined;
  }
  const value = args[key];
  if (typeof value !== 'string') throw invalid(`${key} 必须是字符串。`);
  if (value.length < min) throw invalid(`${key} 不能为空。`);
  if (max !== undefined && value.length > max) throw invalid(`${key} 超过 ${max} 个字符。`);
  if (maxBytes !== undefined && Buffer.byteLength(value, 'utf8') > maxBytes)
    throw invalid(`${key} 超过 ${maxBytes} 字节。`);
  if (pattern && !new RegExp(pattern).test(value)) throw invalid(`${key} 格式不合法。`);
  return value;
}

function integer(args, key, min, max) {
  if (!present(args, key)) return undefined;
  const value = args[key];
  if (!Number.isInteger(value) || value < min || value > max) throw invalid(`${key} 必须是 ${min}–${max} 之间的整数。`);
  return value;
}

function boolean(args, key) {
  if (!present(args, key)) return undefined;
  if (typeof args[key] !== 'boolean') throw invalid(`${key} 必须是布尔值。`);
  return args[key];
}

function oneOf(args, key, values, required = false) {
  if (!present(args, key)) {
    if (required) throw invalid(`缺少参数 ${key}。`);
    return undefined;
  }
  if (!values.includes(args[key])) throw invalid(`${key} 必须是 ${values.join(' / ')} 之一。`);
  return args[key];
}

function plainObject(value, key) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalid(`${key} 必须是对象。`);
  return value;
}

function stringList(args, key, maxItems, maxChars) {
  if (!present(args, key)) return undefined;
  const value = args[key];
  if (!Array.isArray(value) || value.length > maxItems) throw invalid(`${key} 必须是至多 ${maxItems} 项的字符串数组。`);
  for (const item of value)
    if (typeof item !== 'string' || item.length > maxChars) throw invalid(`${key} 的每一项必须是至多 ${maxChars} 字符的字符串。`);
  return value;
}

function envMap(args, key) {
  if (!present(args, key)) return undefined;
  const value = plainObject(args[key], key);
  const entries = Object.entries(value);
  if (entries.length > 64) throw invalid(`${key} 至多 64 项。`);
  for (const [name, item] of entries) {
    if (!/^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(name)) throw invalid(`${key} 的变量名不合法：${name}`);
    if (typeof item !== 'string' || item.length > 4096) throw invalid(`${key}.${name} 必须是至多 4096 字符的字符串。`);
  }
  return value;
}


function sessionSegment(args) {
  const value = text(args, 'sessionId', { max: 200, required: true }).trim();
  if (!value || /[\/\\]/.test(value) || value === '.' || value === '..') throw invalid('sessionId 不合法。');
  return encodeURIComponent(value);
}

function expectation(args) {
  if (!present(args, 'expect')) return undefined;
  const value = plainObject(args.expect, 'expect');
  const result = compact({
    pattern: text(value, 'pattern', { max: 500 }),
    idleMs: integer(value, 'idleMs', 0, WAIT_TIMEOUT_MAX_MS),
  });
  if (Object.keys(result).length === 0) throw invalid('expect 需要 pattern 或 idleMs。');
  return result;
}


function untilCondition(args) {
  const value = plainObject(args.until, 'until');
  const keys = Object.keys(value).filter(key => value[key] !== undefined);
  if (keys.length !== 1) throw invalid('until 必须恰好包含 idleMs、pattern、exit 之一。');
  if (keys[0] === 'idleMs') return { idleMs: integer(value, 'idleMs', 0, WAIT_TIMEOUT_MAX_MS) };
  if (keys[0] === 'pattern') return { pattern: text(value, 'pattern', { max: 500, required: true }) };
  if (keys[0] === 'exit') {
    if (value.exit !== true) throw invalid('until.exit 只能为 true。');
    return { exit: true };
  }
  throw invalid('until 必须恰好包含 idleMs、pattern、exit 之一。');
}


function compact(body) {
  return Object.fromEntries(Object.entries(body).filter(([, value]) => value !== undefined));
}



const sessionIdSchema = { type: 'string', minLength: 1, maxLength: 200, description: 'Terminal session id returned by terminal_open or terminal_list.' };
const slotSchema = {
  type: 'string', pattern: SLOT_PATTERN,
  description: `Credential slot handle from terminal_secret_bind. Put ${SLOT_PLACEHOLDER} where the value belongs; the host substitutes it. Never pass the plaintext.`,
};

const timeoutSchema = (minimum, maximum, fallback) => ({
  type: 'integer', minimum, maximum,
  description: `Timeout in ms (${minimum}–${maximum})${fallback ? `; defaults to ${fallback}` : ''}.`,
});

const READ_ONLY = { readOnlyHint: true, idempotentHint: true, openWorldHint: false };
const MUTATING = { readOnlyHint: false, destructiveHint: false, openWorldHint: true };
const DESTRUCTIVE = { readOnlyHint: false, destructiveHint: true, openWorldHint: true };

const sessionRoute = (args, suffix = '') => `/${sessionSegment(args)}${suffix}`;


function tool(name, title, description, properties, required, annotations, run) {
  const readOnly = annotations.readOnlyHint === true;
  return {
    name, title, description, structured: true,
    annotations: { title, ...annotations },
    inputSchema: { type: 'object', properties, ...(required.length ? { required } : {}) },
    run: (args, signal) => run(args, (method, route, body) => host(signal, method, route, body, { mutating: !readOnly })),
  };
}

const TOOLS = [
  tool('terminal_open', '打开终端会话',
    'Open a long-lived visible terminal session (SSH remote shell, container shell, local shell, WSL or an interactive program such as psql/redis-cli). The user sees it in the terminal drawer. Returns sessionId, drivability and capabilities.',
    {
      transport: { type: 'string', enum: TRANSPORTS, description: 'Where the terminal runs.' },
      target: { type: 'string', minLength: 1, maxLength: 512, description: 'SSH host (user@host or a saved host), container name, WSL distro or service id.' },
      argv: { type: 'array', maxItems: 64, items: { type: 'string', maxLength: 4096 }, description: 'Program and arguments for transport "program".' },
      cwd: { type: 'string', minLength: 1, maxLength: 4096, description: 'Initial working directory.' },
      env: { type: 'object', additionalProperties: { type: 'string', maxLength: 4096 }, description: 'Extra non-credential environment variables.' },
      title: { type: 'string', minLength: 1, maxLength: 120, description: 'Display title.' },
    }, ['transport'], MUTATING,
    (args, call) => call('POST', '', compact({
      transport: oneOf(args, 'transport', TRANSPORTS, true),
      target: text(args, 'target', { max: 512 }),
      argv: stringList(args, 'argv', 64, 4096),
      cwd: text(args, 'cwd', { max: 4096 }),
      env: envMap(args, 'env'),
      title: text(args, 'title', { max: 120 }),
    }))),
  tool('terminal_list', '列出终端会话',
    'List terminal sessions visible to this conversation with state, lease owner and idle time.',
    {}, [], READ_ONLY,
    (_args, call) => call('GET', '')),
  tool('terminal_info', '终端会话详情',
    'Read one terminal session: state, drivability, capabilities, lease owner, last command and any pending prompt.',
    { sessionId: sessionIdSchema }, ['sessionId'], READ_ONLY,
    (args, call) => call('GET', sessionRoute(args))),
  tool('terminal_read', '读取终端输出',
    'Read terminal output incrementally after a cursor. Defaults to 200 lines / 64 KiB; pass the returned cursor to continue.',
    {
      sessionId: sessionIdSchema,
      cursor: { type: 'integer', minimum: 0, description: 'Frame cursor returned by a previous call; omit to read the recent tail.' },
      limit: { type: 'integer', minimum: 1, maximum: 2000, description: 'Maximum lines; defaults to 200.' },
    }, ['sessionId'], READ_ONLY,
    (args, call) => call('POST', sessionRoute(args, '/read'), compact({
      cursor: integer(args, 'cursor', 0, Number.MAX_SAFE_INTEGER),
      limit: integer(args, 'limit', 1, 2000),
    }))),
  tool('terminal_write', '写入终端',
    'Send raw keystrokes or text to the terminal (include "\\n" to press Enter). Use for interactive prompts and REPLs; use terminal_run for shell commands. Denied while the user holds the lease.',
    {
      sessionId: sessionIdSchema,
      data: { type: 'string', minLength: 1, maxLength: MAX_DATA_BYTES, description: 'Text to write; at most 8 KiB.' },
      secretSlot: slotSchema,
      requestId: { type: 'string', minLength: 1, maxLength: 128, description: 'Idempotency key for retries.' },
    }, ['sessionId', 'data'], DESTRUCTIVE,
    (args, call) => call('POST', sessionRoute(args, '/write'), compact({
      data: text(args, 'data', { maxBytes: MAX_DATA_BYTES, required: true }),
      secretSlot: text(args, 'secretSlot', { pattern: SLOT_PATTERN }),
      requestId: text(args, 'requestId', { max: 128 }),
    }))),
  tool('terminal_run', '在终端执行命令',
    'Run one command in the session and collect its output. exitCode is null with evidence "idle" or "pattern" when the session cannot report a real exit code; never treat that as success. cwd and env persist across calls.',
    {
      sessionId: sessionIdSchema,
      command: { type: 'string', minLength: 1, maxLength: MAX_COMMAND_CHARS, description: 'Command line; at most 8000 characters.' },
      timeoutMs: timeoutSchema(RUN_TIMEOUT.min, RUN_TIMEOUT.max, 30_000),
      expect: {
        type: 'object',
        properties: {
          pattern: { type: 'string', minLength: 1, maxLength: 500, description: 'Regex that marks completion in the output.' },
          idleMs: { type: 'integer', minimum: 0, maximum: WAIT_TIMEOUT_MAX_MS, description: 'Treat this much output silence as completion.' },
        },
        description: 'Completion hint for interactive sessions without an exit sentinel.',
      },
      secretSlot: slotSchema,
    }, ['sessionId', 'command'], DESTRUCTIVE,
    (args, call) => call('POST', sessionRoute(args, '/run'), compact({
      command: text(args, 'command', { max: MAX_COMMAND_CHARS, required: true }),
      timeoutMs: integer(args, 'timeoutMs', RUN_TIMEOUT.min, RUN_TIMEOUT.max),
      expect: expectation(args),
      secretSlot: text(args, 'secretSlot', { pattern: SLOT_PATTERN }),
    }))),
  tool('terminal_wait', '等待终端',
    'Wait, bounded, until the terminal goes idle, prints a pattern or exits. Returns matched:false on timeout.',
    {
      sessionId: sessionIdSchema,
      until: {
        type: 'object',
        properties: {
          idleMs: { type: 'integer', minimum: 0, maximum: WAIT_TIMEOUT_MAX_MS, description: 'Output silence to wait for.' },
          pattern: { type: 'string', minLength: 1, maxLength: 500, description: 'Regex to wait for in new output.' },
          exit: { type: 'boolean', enum: [true], description: 'Wait for the session to exit.' },
        },
        minProperties: 1,
        maxProperties: 1,
        description: 'Exactly one of idleMs, pattern or exit.',
      },
      timeoutMs: timeoutSchema(0, WAIT_TIMEOUT_MAX_MS),
    }, ['sessionId', 'until'], READ_ONLY,
    (args, call) => call('POST', sessionRoute(args, '/wait'), compact({
      until: untilCondition(args),
      timeoutMs: integer(args, 'timeoutMs', 0, WAIT_TIMEOUT_MAX_MS),
    }))),
  tool('terminal_resize', '调整终端尺寸',
    'Resize the terminal grid.',
    {
      sessionId: sessionIdSchema,
      cols: { type: 'integer', minimum: 2, maximum: 500 },
      rows: { type: 'integer', minimum: 1, maximum: 300 },
    }, ['sessionId', 'cols', 'rows'], { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    (args, call) => {
      const route = sessionRoute(args, '/resize');
      if (!present(args, 'cols') || !present(args, 'rows')) throw invalid('需要 cols 与 rows。');
      return call('POST', route, { cols: integer(args, 'cols', 2, 500), rows: integer(args, 'rows', 1, 300) });
    }),
  tool('terminal_interrupt', '中断终端',
    'Send an interrupt (Ctrl+C) to the foreground program.',
    { sessionId: sessionIdSchema }, ['sessionId'], DESTRUCTIVE,
    (args, call) => call('POST', sessionRoute(args, '/interrupt'), {})),
  tool('terminal_close', '关闭终端',
    'Close the terminal session. Credential slots bound to it are destroyed unless destroySlots is false.',
    {
      sessionId: sessionIdSchema,
      destroySlots: { type: 'boolean', description: 'Destroy credential slots bound to this session; defaults to true.' },
    }, ['sessionId'], { ...DESTRUCTIVE, idempotentHint: true },
    (args, call) => call('POST', sessionRoute(args, '/close'), compact({ destroySlots: boolean(args, 'destroySlots') }))),
  tool('terminal_secret_bind', '请求终端凭据',
    `Ask the user for a credential through an encrypted form the model never sees. Returns a slot handle with a masked value; reference it via secretSlot and ${SLOT_PLACEHOLDER} in terminal_write or terminal_run. Never ask the user to paste credentials into chat.`,
    {
      sessionId: sessionIdSchema,
      kind: { type: 'string', enum: SECRET_KINDS, description: 'Kind of credential to request.' },
      label: { type: 'string', minLength: 1, maxLength: 120, description: 'What the credential is for, shown to the user.' },
    }, ['sessionId', 'kind'], { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    (args, call) => call('POST', sessionRoute(args, '/secret'), compact({
      kind: oneOf(args, 'kind', SECRET_KINDS, true),
      label: text(args, 'label', { max: 120 }),
    }))),
];

serveTools('terminal-use', TOOLS, 'TERMINAL_USE_ERROR');

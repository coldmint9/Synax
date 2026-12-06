import { mcpExtensionSchema } from '../../../../../services/local-node/modules/extensions/schemas'
import type { McpServerConfig } from '../../../shared/contracts/config'

const transportError =
  '仅支持本地命令（stdio）与远程 HTTP / Supported transports: stdio, Streamable HTTP'

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function parseJsonObject(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    throw new Error('JSON 格式无效，请检查 / Invalid JSON')
  }
}






export function mcpJsonEntries(text: string): Array<[string, unknown]> {
  if (!text.trim())
    throw new Error('请粘贴 MCP 配置 / Paste an MCP configuration')
  const parsed = parseJsonObject(text)
  if (!isRecord(parsed))
    throw new Error('请粘贴 JSON 对象 / Expected a JSON object')
  const wrapper = ['mcpServers', 'servers'].find((key) => key in parsed)
  if (wrapper) {
    const servers = parsed[wrapper]
    if (!isRecord(servers))
      throw new Error(`${wrapper} 必须是对象 / ${wrapper} must be an object`)
    const entries = Object.entries(servers)
    if (!entries.length)
      throw new Error('没有可安装的服务 / No servers found')
    return entries
  }
  return [['', parsed]]
}

function httpEndpoint(value: unknown): string {
  const url = typeof value === 'string' ? value.trim() : ''
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    throw new Error('请填写有效的 HTTP(S) 服务地址 / Enter a valid HTTP(S) URL')
  }
  if (
    !['http:', 'https:'].includes(parsed.protocol) ||
    parsed.username ||
    parsed.password
  )
    throw new Error(
      '仅支持无内嵌凭据的 HTTP(S) 地址 / Use an HTTP(S) URL without embedded credentials',
    )
  return url
}

export function validateMcp(
  value: unknown,
  name: string,
  id = 'custom-preview',
): McpServerConfig {
  if (!name.trim() || name.trim().length > 128)
    throw new Error('名称需要 1–128 个字符 / Name must contain 1–128 characters')
  if (!isRecord(value))
    throw new Error('MCP 配置必须是对象 / MCP configuration must be an object')
  const raw = value
  const type = raw.transport ?? raw.type
  if (
    type !== undefined &&
    !['stdio', 'http', 'streamable-http'].includes(String(type))
  )
    throw new Error(transportError)
  if (raw.command && raw.url)
    throw new Error('command 和 url 只能填写一种 / Use either command or url')
  const transport =
    type === 'stdio'
      ? 'stdio'
      : type === 'http' || type === 'streamable-http' || raw.url !== undefined
        ? 'http'
        : 'stdio'
  if (transport === 'http' && raw.command)
    throw new Error('HTTP 配置不能包含 command / HTTP configuration cannot include command')
  if (transport === 'stdio' && raw.url)
    throw new Error('本地命令配置不能包含 url / stdio configuration cannot include url')
  if (transport === 'stdio' && !String(raw.command ?? '').trim())
    throw new Error('请填写可执行命令 / Command is required')
  if (transport === 'http' && !String(raw.url ?? '').trim())
    throw new Error('请填写服务地址 / Endpoint URL is required')

  const normalized: Record<string, unknown> = {
    ...raw,
    id,
    name: name.trim(),
    transport,
  }
  if (transport === 'http') {
    normalized.command = ''
    normalized.url = httpEndpoint(raw.url)
  } else {
    normalized.command = String(raw.command ?? '').trim()
    delete normalized.url
  }
  const result = mcpExtensionSchema.safeParse(normalized)
  if (!result.success)
    throw new Error(
      result.error.issues
        .map(
          (issue) =>
            `${issue.path.join('.') || '配置'}: ${issue.message}`,
        )
        .join('\n'),
    )
  return result.data
}





export function stringMap(text: string): Record<string, string> {
  const trimmed = text.trim()
  if (!trimmed) return {}
  if (trimmed.startsWith('{')) {
    const value: unknown = parseJsonObject(trimmed)
    if (
      !isRecord(value) ||
      Object.values(value).some((item) => typeof item !== 'string')
    )
      throw new Error(
        '请填写字符串键值对 JSON 对象 / Expected an object with string values',
      )
    return value as Record<string, string>
  }
  const result: Record<string, string> = {}
  trimmed.split('\n').forEach((line, index) => {
    const entry = line.trim()
    if (!entry || entry.startsWith('#')) return
    const equals = entry.indexOf('=')
    const colon = entry.indexOf(':')
    const at =
      equals < 0 ? colon : colon < 0 ? equals : Math.min(equals, colon)
    if (at <= 0)
      throw new Error(
        `第 ${index + 1} 行请使用 KEY=VALUE 或 Key: Value / Line ${index + 1} needs KEY=VALUE or Key: Value`,
      )
    const key = entry.slice(0, at).trim()
    if (!key)
      throw new Error(
        `第 ${index + 1} 行缺少名称 / Line ${index + 1} needs a name`,
      )
    result[key] = entry.slice(at + 1).trim()
  })
  return result
}

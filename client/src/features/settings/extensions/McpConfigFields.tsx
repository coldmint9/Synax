import { Field, Input, Label, TextArea } from '@/shared/ui/ui/Field'
import { Tab, TabGroup, TabList, TabPanel, TabPanels } from '@/shared/ui/ui/Tabs'
import { AppSelect } from '../../../shared/ui/AppSelect'
import { useLocale } from '../../../shared/hooks/useLocale'
import { useExtensionCopy } from './extension-copy'
import { mcpJsonEntries } from './mcp-config'
import type { McpDraft } from './mcp-draft'

const example =
  '{\n  "mcpServers": {\n    "filesystem": {\n      "command": "npx",\n      "args": ["-y", "@modelcontextprotocol/server-filesystem"]\n    }\n  }\n}'

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

function transportOf(value: unknown, zh: boolean): string {
  const raw = asRecord(value)
  if (!raw) return ''
  const type = raw.transport ?? raw.type
  if (
    raw.url !== undefined ||
    type === 'http' ||
    type === 'streamable-http'
  )
    return zh ? '远程 HTTP' : 'Remote HTTP'
  return zh ? '本地命令' : 'Local command'
}

function targetOf(value: unknown): string {
  const raw = asRecord(value)
  if (!raw) return ''
  if (typeof raw.url === 'string' && raw.url.trim()) return raw.url.trim()
  const args = Array.isArray(raw.args)
    ? raw.args.filter((arg): arg is string => typeof arg === 'string')
    : []
  return [raw.command, ...args]
    .filter((part): part is string => typeof part === 'string' && Boolean(part.trim()))
    .join(' ')
}






export function McpConfigFields({
  draft,
  onChange,
  autoFocus = false,
}: {
  draft: McpDraft
  onChange: (value: McpDraft) => void
  autoFocus?: boolean
}) {
  const copy = useExtensionCopy()
  const zh = useLocale().locale.startsWith('zh')
  const manual = draft.manual
  const update = (patch: Partial<McpDraft['manual']>) =>
    onChange({ ...draft, manual: { ...manual, ...patch } })
  let entries: Array<[string, unknown]> = []
  try {
    if (draft.json.trim()) entries = mcpJsonEntries(draft.json)
  } catch {
  }
  const bare = entries.length === 1 && entries[0][0] === ''
  const raw = bare ? entries[0][1] : null
  const hasName =
    raw &&
    typeof raw === 'object' &&
    'name' in raw &&
    typeof raw.name === 'string' &&
    raw.name.trim()
  const selected =
    entries.length === 1
      ? entries[0]
      : entries.find(([key]) => key === draft.selectedServer)
  const summary = selected
    ? [
        selected[0] || String(asRecord(selected[1])?.name ?? ''),
        transportOf(selected[1], zh),
        targetOf(selected[1]),
      ].filter(Boolean)
    : []
  return (
    <TabGroup
      selectedIndex={draft.method === 'json' ? 0 : 1}
      onChange={(index) =>
        onChange({ ...draft, method: index === 0 ? 'json' : 'manual' })
      }
    >
      <TabList
        aria-label={zh ? 'MCP 配置方式' : 'MCP configuration method'}
        className="mcp-config-tabs"
      >
        <Tab>{zh ? '粘贴 JSON' : 'Paste JSON'}</Tab>
        <Tab>{zh ? '填写表单' : 'Fill in the form'}</Tab>
      </TabList>
      <TabPanels>
        <TabPanel>
          <div className="extension-form mcp-config-panel">
            <Field>
              <Label>{zh ? 'MCP JSON 配置' : 'MCP JSON configuration'}</Label>
              <TextArea
                autoFocus={autoFocus}
                rows={10}
                spellCheck={false}
                className="mcp-config-json"
                placeholder={example}
                value={draft.json}
                onChange={(event) =>
                  onChange({
                    ...draft,
                    json: event.currentTarget.value,
                    selectedServer: '',
                    jsonName: '',
                  })
                }
              />
            </Field>
            <p className="extension-form-note">
              {zh
                ? '支持 Claude Desktop、Cursor 的 mcpServers 片段，或 VS Code 的 servers。'
                : 'Paste a mcpServers snippet from Claude Desktop or Cursor, or servers from VS Code.'}
            </p>
            {entries.length > 1 && (
              <AppSelect
                label={
                  zh
                    ? `检测到 ${entries.length} 个服务，选择要安装的一个`
                    : `Found ${entries.length} servers; choose one to install`
                }
                value={draft.selectedServer}
                onChange={(value) =>
                  onChange({ ...draft, selectedServer: value ?? '' })
                }
                options={[
                  { key: '', label: zh ? '请选择一个服务' : 'Select one server' },
                  ...entries.map(([key]) => ({ key, label: key })),
                ]}
              />
            )}
            {summary.length > 0 && (
              <p className="extension-form-note">
                {zh ? '识别到：' : 'Detected: '}
                {summary.join(' · ')}
              </p>
            )}
            {bare && !hasName && (
              <Field>
                <Label>{copy.name}</Label>
                <Input
                  maxLength={128}
                  value={draft.jsonName}
                  onChange={(event) =>
                    onChange({ ...draft, jsonName: event.currentTarget.value })
                  }
                />
              </Field>
            )}
          </div>
        </TabPanel>
        <TabPanel>
          <div className="extension-form mcp-config-panel">
            <Field>
              <Label>{copy.name}</Label>
              <Input
                autoFocus={autoFocus}
                maxLength={128}
                value={manual.name}
                onChange={(event) =>
                  update({ name: event.currentTarget.value })
                }
              />
            </Field>
            <AppSelect
              label={copy.mode}
              value={manual.transport}
              onChange={(value) =>
                update({ transport: value as 'stdio' | 'http' })
              }
              options={[
                {
                  key: 'stdio',
                  label: zh ? '本地命令（stdio）' : 'Local command (stdio)',
                },
                {
                  key: 'http',
                  label: zh ? '远程服务（HTTP）' : 'Remote server (HTTP)',
                },
              ]}
            />
            {manual.transport === 'stdio' ? (
              <>
                <Field>
                  <Label>{copy.command}</Label>
                  <Input
                    placeholder="npx / uvx / node"
                    value={manual.command}
                    onChange={(event) =>
                      update({ command: event.currentTarget.value })
                    }
                  />
                </Field>
                <Field>
                  <Label>{copy.args}</Label>
                  <TextArea
                    rows={3}
                    className="font-mono text-xs"
                    value={manual.args}
                    onChange={(event) =>
                      update({ args: event.currentTarget.value })
                    }
                  />
                </Field>
              </>
            ) : (
              <Field>
                <Label>{copy.endpoint}</Label>
                <Input
                  type="url"
                  placeholder="https://example.com/mcp"
                  value={manual.url}
                  onChange={(event) => update({ url: event.currentTarget.value })}
                />
              </Field>
            )}
            <details>
              <summary>{copy.advanced}</summary>
              <div className="extension-form">
                {manual.transport === 'stdio' ? (
                  <>
                    <Field>
                      <Label>{copy.cwd}</Label>
                      <Input
                        value={manual.cwd}
                        onChange={(event) =>
                          update({ cwd: event.currentTarget.value })
                        }
                      />
                    </Field>
                    <Field>
                      <Label>{copy.envLines}</Label>
                      <TextArea
                        className="font-mono text-xs"
                        placeholder="API_KEY=sk-xxx"
                        value={manual.env}
                        onChange={(event) =>
                          update({ env: event.currentTarget.value })
                        }
                      />
                    </Field>
                  </>
                ) : (
                  <Field>
                    <Label>{copy.headerLines}</Label>
                    <TextArea
                      className="font-mono text-xs"
                      placeholder="Authorization: Bearer xxx"
                      value={manual.headers}
                      onChange={(event) =>
                        update({ headers: event.currentTarget.value })
                      }
                    />
                  </Field>
                )}
              </div>
            </details>
          </div>
        </TabPanel>
      </TabPanels>
    </TabGroup>
  )
}

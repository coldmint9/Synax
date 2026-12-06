import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { McpServersSection } from './McpServersSection'
import { configApi } from '../../../adapters/transport/config'

const translate = vi.hoisted(() =>
  vi.fn((key: string, params?: Record<string, unknown>) =>
    key === 'settingsMcpUnavailable' ? `${key}:${String(params?.reason)}` : key,
  ),
)
vi.mock('../../../shared/hooks/useLocale', () => ({ useLocale: () => ({ locale: 'zh', t: translate }) }))
vi.mock('../../../adapters/transport/config', () => ({ configApi: { testMcpServer: vi.fn() } }))
describe('McpServersSection', () => {
  it('can re-enable a disabled service', async () => {
    const onSave = vi.fn().mockResolvedValue(undefined)
    const user = userEvent.setup()
    render(<McpServersSection servers={[{ id: 'docs', name: 'Docs', command: 'docs', enabled: false }]} onSave={onSave} />)
    await user.click(screen.getByRole('switch', { name: 'extensionToggle' }))
    await waitFor(() => expect(onSave).toHaveBeenCalledWith([{ id: 'docs', name: 'Docs', command: 'docs', enabled: true }]))
  })
  it('keeps one enable switch per server row', () => {
    render(<McpServersSection servers={[{ id: 'docs', name: 'Docs', command: 'docs' }]} onSave={vi.fn()} />)
    expect(screen.getAllByRole('switch')).toHaveLength(1)
  })
  it('retains the editor and arguments containing commas after a failed save', async () => {
    const onSave = vi.fn().mockRejectedValue(new Error('Save failed'))
    const user = userEvent.setup()
    render(<McpServersSection servers={[{ id: 'docs', name: 'Docs', command: 'docs', args: ['a,b'] }]} onSave={onSave} />)
    await user.click(screen.getByRole('button', { name: 'extensionActions' }))
    await user.click(screen.getByRole('menuitem', { name: 'settingsMcpEdit' }))
    await user.click(screen.getByRole('button', { name: 'settingsMcpSave' }))
    await waitFor(() => expect(onSave).toHaveBeenCalledWith([expect.objectContaining({ args: ['a,b'] })]))
    expect(screen.getByRole('dialog')).toBeInTheDocument()
    expect(screen.getByRole('alert')).toHaveTextContent('Save failed')
  })
  it('keeps enabled state unchanged when persistence fails', async () => {
    const onSave = vi.fn().mockRejectedValue(new Error('Offline'))
    render(<McpServersSection servers={[{ id: 'docs', name: 'Docs', command: 'docs' }]} onSave={onSave} />)
    await userEvent.setup().click(screen.getByRole('switch', { name: 'extensionToggle' }))
    await waitFor(() => expect(onSave).toHaveBeenCalledWith([expect.objectContaining({ enabled: false })]))
    expect(screen.getByRole('switch', { name: 'extensionToggle' })).toBeChecked()
  })

  it('confirms uninstall and retains configuration if removal fails', async () => {
    const onSave = vi.fn().mockRejectedValueOnce(new Error('Offline')).mockResolvedValue(undefined)
    const user = userEvent.setup()
    render(<McpServersSection servers={[{ id: 'docs', name: 'Docs', command: 'docs' }]} onSave={onSave} />)
    await user.click(screen.getByRole('button', { name: 'extensionActions' }))
    await user.click(screen.getByRole('menuitem', { name: 'settingsMcpDelete' }))
    expect(onSave).not.toHaveBeenCalled()
    await user.click(screen.getByRole('button', { name: 'skillMarketUninstall' }))
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Offline'))
    expect(screen.getByRole('alertdialog')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'skillMarketUninstall' }))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument())
    expect(onSave).toHaveBeenLastCalledWith([])
    
    await waitFor(() =>
      expect(screen.queryByText('Docs')).not.toBeInTheDocument(),
    )
  })

  it('keeps built-in servers switchable but not editable or removable', async () => {
    const onSave = vi.fn().mockResolvedValue(undefined)
    const user = userEvent.setup()
    render(<McpServersSection servers={[{ id: 'builtin-code-knowledge', name: 'code-knowledge', command: '/opt/python3', builtin: true }]} onSave={onSave} />)
    expect(screen.getByText('settingsMcpBuiltin')).toBeInTheDocument()
    await user.click(screen.getByRole('switch', { name: 'extensionToggle' }))
    await waitFor(() => expect(onSave).toHaveBeenCalledWith([expect.objectContaining({ id: 'builtin-code-knowledge', enabled: false })]))
    await user.click(screen.getByRole('button', { name: 'extensionActions' }))
    expect(screen.queryByRole('menuitem', { name: 'settingsMcpEdit' })).not.toBeInTheDocument()
    expect(screen.queryByRole('menuitem', { name: 'settingsMcpDelete' })).not.toBeInTheDocument()
    expect(screen.getByRole('menuitem', { name: 'settingsMcpTest' })).not.toHaveAttribute('aria-disabled', 'true')
  })

  it('shows a built-in preparing in the background and blocks testing it', async () => {
    const user = userEvent.setup()
    render(<McpServersSection servers={[{ id: 'builtin-serena', name: 'serena', command: 'uvx', builtin: true, enabled: false, preparing: true }]} onSave={vi.fn()} />)
    expect(screen.getByText('settingsMcpPreparing')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'extensionActions' }))
    expect(screen.getByRole('menuitem', { name: 'settingsMcpTest' })).toHaveAttribute('aria-disabled', 'true')
  })

  it('explains why a built-in server is unavailable and blocks testing it without a command', async () => {
    const user = userEvent.setup()
    render(<McpServersSection servers={[{ id: 'builtin-serena', name: 'serena', command: '', builtin: true, enabled: false, unavailableReason: 'Install uv (uvx) to enable Serena.' }]} onSave={vi.fn()} />)

    expect(screen.getByRole('status')).toHaveTextContent(
      'settingsMcpUnavailable:Install uv (uvx) to enable Serena.',
    )

    await user.click(screen.getByRole('button', { name: 'extensionActions' }))
    expect(screen.getByRole('menuitem', { name: 'settingsMcpTest' })).toHaveAttribute('aria-disabled', 'true')
  })

  it('installs a pasted remote MCP server from JSON', async () => {
    const onSave = vi.fn().mockResolvedValue(undefined)
    const user = userEvent.setup()
    render(<McpServersSection servers={[]} onSave={onSave} />)

    await user.click(screen.getByRole('button', { name: 'settingsMcpAddServer' }))
    expect(screen.getByRole('tab', { name: '粘贴 JSON' })).toHaveAttribute('aria-selected', 'true')
    fireEvent.change(screen.getByRole('textbox', { name: 'MCP JSON 配置' }), {
      target: { value: JSON.stringify({ mcpServers: { remote: { url: 'https://example.test/mcp' } } }) },
    })
    await user.click(screen.getByRole('button', { name: 'settingsMcpInstallAction' }))

    await waitFor(() => expect(onSave).toHaveBeenCalledWith([
      expect.objectContaining({ name: 'remote', transport: 'http', url: 'https://example.test/mcp', command: '', enabled: true }),
    ]))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('installs a remote MCP server from the form', async () => {
    const onSave = vi.fn().mockResolvedValue(undefined)
    const user = userEvent.setup()
    render(<McpServersSection servers={[]} onSave={onSave} />)

    await user.click(screen.getByRole('button', { name: 'settingsMcpAddServer' }))
    await user.click(screen.getByRole('tab', { name: '填写表单' }))
    await user.type(screen.getByRole('textbox', { name: '名称' }), 'Remote')
    await user.click(screen.getByRole('button', { name: '接入方式' }))
    await user.click(await screen.findByRole('option', { name: '远程服务（HTTP）' }))
    await user.type(screen.getByRole('textbox', { name: '服务地址' }), 'https://example.test/mcp')
    await user.click(screen.getByRole('button', { name: 'settingsMcpInstallAction' }))

    await waitFor(() => expect(onSave).toHaveBeenCalledWith([
      expect.objectContaining({ name: 'Remote', transport: 'http', url: 'https://example.test/mcp', enabled: true }),
    ]))
  })

  it('keeps the dialog open and explains invalid JSON', async () => {
    const onSave = vi.fn()
    const user = userEvent.setup()
    render(<McpServersSection servers={[]} onSave={onSave} />)

    await user.click(screen.getByRole('button', { name: 'settingsMcpAddServer' }))
    fireEvent.change(screen.getByRole('textbox', { name: 'MCP JSON 配置' }), { target: { value: '{broken' } })
    await user.click(screen.getByRole('button', { name: 'settingsMcpInstallAction' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('JSON 格式无效')
    expect(onSave).not.toHaveBeenCalled()
    expect(screen.getByRole('dialog')).toBeInTheDocument()
  })

  it('tests the pasted configuration before installing it', async () => {
    const onSave = vi.fn().mockResolvedValue(undefined)
    vi.mocked(configApi.testMcpServer).mockResolvedValue({ ok: true, tools: [{ name: 'search' }] })
    const user = userEvent.setup()
    render(<McpServersSection servers={[]} onSave={onSave} />)

    await user.click(screen.getByRole('button', { name: 'settingsMcpAddServer' }))
    fireEvent.change(screen.getByRole('textbox', { name: 'MCP JSON 配置' }), {
      target: { value: JSON.stringify({ mcpServers: { remote: { url: 'https://example.test/mcp' } } }) },
    })
    await user.click(screen.getByRole('button', { name: 'settingsMcpTest' }))

    await waitFor(() => expect(configApi.testMcpServer).toHaveBeenCalledWith(
      expect.objectContaining({ transport: 'http', url: 'https://example.test/mcp' }),
    ))
    expect(await screen.findByText(/settingsMcpConnectedTools/)).toBeInTheDocument()
  })

  it('edits a remote server through the form and keeps its endpoint', async () => {
    const onSave = vi.fn().mockResolvedValue(undefined)
    const user = userEvent.setup()
    render(<McpServersSection servers={[{ id: 'remote', name: 'Remote', transport: 'http', command: '', url: 'https://example.test/old' }]} onSave={onSave} />)

    expect(screen.getByText('https://example.test/old')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'extensionActions' }))
    await user.click(screen.getByRole('menuitem', { name: 'settingsMcpEdit' }))
    const endpoint = screen.getByRole('textbox', { name: '服务地址' })
    expect(endpoint).toHaveValue('https://example.test/old')
    await user.clear(endpoint)
    await user.type(endpoint, 'https://example.test/new')
    await user.click(screen.getByRole('button', { name: 'settingsMcpSave' }))

    await waitFor(() => expect(onSave).toHaveBeenCalledWith([
      expect.objectContaining({ id: 'remote', transport: 'http', url: 'https://example.test/new', command: '' }),
    ]))
  })


})

import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { McpDiscoveryPanel, uniqueDiscoveredId } from './McpDiscoveryPanel'
import { configApi } from '../../../adapters/transport/config'
import type { McpDiscoveryResponse } from '../../../shared/contracts/config'

vi.mock('../../../shared/hooks/useLocale', () => ({
  useLocale: () => ({ locale: 'zh', t: (key: string) => key }),
}))
vi.mock('../../../adapters/transport/config', () => ({
  configApi: { discoverMcp: vi.fn() },
}))

const discovered = {
  fingerprint: 'fp-docs',
  server: { id: 'docs', name: 'Docs', command: 'run-docs', args: ['--stdio'] },
  sources: [{ client: 'Cursor', path: '~/.cursor/mcp.json', scope: 'user' as const }],
}

const response = (
  overrides: Partial<McpDiscoveryResponse> = {},
): McpDiscoveryResponse => ({
  servers: [discovered],
  scannedFiles: 1,
  warnings: [],
  unsupported: [],
  ...overrides,
})

beforeEach(() => {
  vi.resetAllMocks()
  vi.mocked(configApi.discoverMcp).mockResolvedValue(response())
})

describe('MCP local discovery', () => {
  it('lists a discovered server with its client and imports it into the global list', async () => {
    const onImport = vi.fn().mockResolvedValue(undefined)
    render(<McpDiscoveryPanel servers={[]} onImport={onImport} />)

    expect(await screen.findByText('Docs')).toBeInTheDocument()
    expect(screen.getByText('Cursor')).toBeInTheDocument()
    expect(screen.getByText('run-docs --stdio')).toBeInTheDocument()

    await userEvent.setup().click(screen.getByRole('switch'))

    await waitFor(() =>
      expect(onImport).toHaveBeenCalledWith([
        expect.objectContaining({
          id: 'docs',
          name: 'Docs',
          enabled: true,
        }),
      ]),
    )
  })

  it('marks a configured signature as enabled and does not import twice', async () => {
    const onImport = vi.fn()
    render(
      <McpDiscoveryPanel
        servers={[{ id: 'docs', name: 'Docs', command: 'run-docs', args: ['--stdio'] }]}
        onImport={onImport}
      />,
    )

    expect(await screen.findByText('settingsMcpDiscoveryEnabled')).toBeInTheDocument()
    const toggle = screen.getByRole('switch')
    expect(toggle).toBeDisabled()
  })

  it('gives an imported name a collision-free id', async () => {
    const onImport = vi.fn().mockResolvedValue(undefined)
    render(
      <McpDiscoveryPanel
        servers={[{ id: 'docs', name: 'Docs', command: 'other' }]}
        onImport={onImport}
      />,
    )

    await userEvent.setup().click(await screen.findByRole('switch'))

    await waitFor(() =>
      expect(onImport).toHaveBeenCalledWith([
        expect.objectContaining({ id: 'docs' }),
        expect.objectContaining({ id: 'docs-2', name: 'Docs', enabled: true }),
      ]),
    )
  })

  it('reports an empty scan and a failed scan', async () => {
    vi.mocked(configApi.discoverMcp).mockResolvedValueOnce(
      response({ servers: [] }),
    )
    const { unmount } = render(<McpDiscoveryPanel servers={[]} onImport={vi.fn()} />)
    expect(await screen.findByText('settingsMcpDiscoveryEmpty')).toBeInTheDocument()
    unmount()

    vi.mocked(configApi.discoverMcp).mockRejectedValueOnce(new Error('scan failed'))
    render(<McpDiscoveryPanel servers={[]} onImport={vi.fn()} />)
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'settingsMcpDiscoveryFailed',
    )
  })

  it('normalizes an unusable discovered id', () => {
    expect(uniqueDiscoveredId('', new Set())).toBe('mcp')
    expect(uniqueDiscoveredId('My Server!', new Set())).toBe('My-Server')
    expect(uniqueDiscoveredId('docs', new Set(['docs', 'docs-2']))).toBe('docs-3')
  })
})

import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { McpSettingsPage } from './McpSettingsPage'
import { configApi } from '../../../adapters/transport/config'

vi.mock('../../../shared/hooks/useLocale', () => ({
  useLocale: () => ({ locale: 'zh', t: (key: string) => key }),
}))
vi.mock('../../../adapters/transport/extensions', () => ({
  extensionsApi: { list: vi.fn() },
}))
vi.mock('../../../adapters/transport/config', () => ({
  configApi: {
    testMcpServer: vi.fn(),
    discoverMcp: vi.fn().mockResolvedValue({
      servers: [],
      scannedFiles: 0,
      warnings: [],
      unsupported: [],
    }),
  },
}))
vi.mock('../useComputerUseStatus', () => ({
  useComputerUseStatus: () => null,
}))

const servers = [
  { id: 'shared', name: 'Shared', command: 'run-shared' },
  {
    id: 'gonly',
    name: 'Global Only',
    command: 'run-only',
    enabled: false,
  },
]

beforeEach(() => {
  vi.resetAllMocks()
  vi.mocked(configApi.discoverMcp).mockResolvedValue({
    servers: [],
    scannedFiles: 0,
    warnings: [],
    unsupported: [],
  })
})

async function renderPage(
  props: Partial<React.ComponentProps<typeof McpSettingsPage>> = {},
) {
  const view = render(
    <McpSettingsPage servers={servers} onSaveServers={vi.fn()} {...props} />,
  )
  await screen.findByText('settingsMcpDiscoveryEmpty')
  return view
}

describe('MCP settings page', () => {
  it('shows the single global catalog without scope tabs', async () => {
    await renderPage()

    expect(screen.getByRole('heading', { name: 'MCP' })).toBeInTheDocument()
    expect(screen.getByText('Shared')).toBeInTheDocument()
    expect(screen.getByText('Global Only')).toBeInTheDocument()
    expect(screen.queryByRole('tablist')).toBeNull()
    expect(screen.queryByText('本项目')).toBeNull()
    expect(screen.queryByText('所有项目')).toBeNull()
  })

  it('saves the whole global list when a server is toggled', async () => {
    const onSaveServers = vi.fn().mockResolvedValue(undefined)
    await renderPage({ onSaveServers })

    const toggles = screen.getAllByRole('switch', { name: 'extensionToggle' })
    await userEvent.setup().click(toggles[1])

    await waitFor(() =>
      expect(onSaveServers).toHaveBeenCalledWith([
        expect.objectContaining({ id: 'shared' }),
        expect.objectContaining({ id: 'gonly', enabled: true }),
      ]),
    )
  })

  it('keeps machine-wide local discovery on the same page', async () => {
    await renderPage()

    expect(
      await screen.findByText('settingsMcpDiscoveryTitle'),
    ).toBeInTheDocument()
    expect(screen.getByText('settingsMcpDiscoveryEmpty')).toBeInTheDocument()
  })

  it('keeps the built-in Computer Use row on the same page', async () => {
    await renderPage({ onSaveComputerUse: vi.fn() })

    expect(screen.getByText('Cua Driver')).toBeInTheDocument()
  })

})

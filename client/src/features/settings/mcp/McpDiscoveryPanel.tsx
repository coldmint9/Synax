import { useCallback, useRef, useState } from 'react'
import { LoadingIcon } from "@/shared/ui/ui/LoadingIcon";
import { RefreshCw } from '@/shared/ui/icons'
import { Plug } from 'lucide-react'
import { Button } from '@/shared/ui/ui/Button'
import { Switch } from '@/shared/ui/ui/Toggle'
import { configApi } from '../../../adapters/transport/config'
import { mcpSignature } from '../../../adapters/transport/local-discovery'
import type {
  DiscoveredMcpServer,
  McpDiscoveryResponse,
  McpServerConfig,
} from '../../../shared/contracts/config'
import { useLocale } from '../../../shared/hooks/useLocale'

type ScanState =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'ready'; result: McpDiscoveryResponse }

function launchLine(server: McpServerConfig): string {
  if (server.transport === 'http') return server.url ?? ''
  return [server.command, ...(server.args ?? [])].join(' ').trim()
}


export function uniqueDiscoveredId(
  candidate: string,
  used: ReadonlySet<string>,
): string {
  const base =
    candidate
      .trim()
      .replace(/[^A-Za-z0-9._-]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'mcp'
  if (!used.has(base)) return base
  let suffix = 2
  while (used.has(`${base}-${suffix}`)) suffix += 1
  return `${base}-${suffix}`
}





export function McpDiscoveryPanel({
  servers,
  onImport,
}: {
  servers: McpServerConfig[]
  onImport: (servers: McpServerConfig[]) => Promise<void>
}) {
  const { t } = useLocale()
  const [scan, setScan] = useState<ScanState>({ status: 'loading' })
  const [importing, setImporting] = useState<string | null>(null)
  const [importError, setImportError] = useState<string | null>(null)
  
  const mounted = useRef(false)

  const refresh = useCallback(async () => {
    setScan({ status: 'loading' })
    try {
      const result = await configApi.discoverMcp()
      if (mounted.current) setScan({ status: 'ready', result })
    } catch (err) {
      if (!mounted.current) return
      setScan({
        status: 'error',
        message: err instanceof Error ? err.message : String(err),
      })
    }
  }, [])

  
  
  const attachPanel = useCallback(
    (node: HTMLElement | null) => {
      if (!node) return
      mounted.current = true
      void refresh()
      return () => {
        mounted.current = false
      }
    },
    [refresh],
  )

  async function importServer(item: DiscoveredMcpServer): Promise<void> {
    setImporting(item.fingerprint)
    setImportError(null)
    try {
      const used = new Set(servers.map((server) => server.id))
      const id = uniqueDiscoveredId(item.server.id, used)
      await onImport([
        ...servers,
        {
          ...item.server,
          id,
          name: item.server.name?.trim() || id,
          enabled: true,
        },
      ])
    } catch (err) {
      setImportError(err instanceof Error ? err.message : t('settingsMcpSaveFailed'))
    } finally {
      setImporting(null)
    }
  }

  const configured = new Set(servers.map(mcpSignature))
  const result = scan.status === 'ready' ? scan.result : null
  const warnings = result?.warnings ?? []
  const unsupported = result?.unsupported ?? []

  return (
    <section
      ref={attachPanel}
      className="mcp-discovery"
      aria-label={t('settingsMcpDiscoveryTitle')}
      aria-busy={scan.status === 'loading'}
    >
      <header className="mcp-discovery__head">
        <h2>{t('settingsMcpDiscoveryTitle')}</h2>
        <Button
          size="sm"
          variant="ghost"
          iconOnly
          aria-label={t('settingsMcpDiscoveryRefresh')}
          disabled={scan.status === 'loading'}
          onClick={() => void refresh()}
        >
          <RefreshCw
            size={13}
            className={scan.status === 'loading' ? 'animate-spin' : undefined}
          />
        </Button>
      </header>

      {scan.status === 'loading' && (
        <p role="status" className="mcp-discovery__note">
          <LoadingIcon size={12} aria-hidden="true" />
          {t('settingsMcpDiscoveryLoading')}
        </p>
      )}
      {scan.status === 'error' && (
        <p role="alert" className="mcp-discovery__note text-destructive">
          {t('settingsMcpDiscoveryFailed', { error: scan.message })}
        </p>
      )}
      {scan.status === 'ready' && result?.servers.length === 0 && (
        <p className="mcp-discovery__note">{t('settingsMcpDiscoveryEmpty')}</p>
      )}
      {importError && (
        <p role="alert" className="mcp-discovery__note text-destructive">
          {importError}
        </p>
      )}

      {result?.servers.length ? (
        <ul className="mcp-server-list">
          {result.servers.map((item) => {
            const name = item.server.name?.trim() || item.server.id
            const installed = configured.has(mcpSignature(item.server))
            return (
              <li className="extension-row" key={item.fingerprint}>
                <div className="extension-row-open">
                  <span className="extension-row-icon">
                    <Plug size={17} strokeWidth={1.6} />
                  </span>
                  <span className="extension-row-copy">
                    <span className="extension-row-title">
                      <strong title={name}>{name}</strong>
                    </span>
                    <span
                      className="extension-row-description"
                      title={launchLine(item.server)}
                    >
                      {launchLine(item.server)}
                    </span>
                    <span className="extension-row-source">
                      {[...new Set(item.sources.map((source) => source.client))].join(' · ')}
                    </span>
                  </span>
                </div>
                <div className="extension-row-actions">
                  <span className="extension-row-state">
                    {installed
                      ? t('settingsMcpDiscoveryEnabled')
                      : t('settingsMcpDiscoveryAvailable')}
                  </span>
                  <Switch
                    size="md"
                    checked={installed}
                    disabled={installed || importing === item.fingerprint}
                    aria-label={
                      installed
                        ? t('settingsMcpDiscoveryEnabledLabel', { name })
                        : t('settingsMcpEnableDiscovered', { name })
                    }
                    onChange={() => void importServer(item)}
                  />
                </div>
              </li>
            )
          })}
        </ul>
      ) : null}

      {warnings.length > 0 && (
        <p className="mcp-discovery__note">
          {t('settingsMcpDiscoveryWarnings', { count: warnings.length })}
        </p>
      )}
      {unsupported.length > 0 && (
        <p className="mcp-discovery__note">
          {unsupported
            .slice(0, 2)
            .map((item) => `${item.name}: ${item.reason}`)
            .join(' · ')}
        </p>
      )}
    </section>
  )
}

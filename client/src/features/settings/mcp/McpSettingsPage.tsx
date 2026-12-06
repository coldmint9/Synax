import { InfoTooltip } from '@/shared/ui/ui/InfoTooltip'
import type { GlobalConfig, McpServerConfig } from '../../../shared/contracts/config'
import { McpServersSection } from '../components/McpServersSection'
import { McpDiscoveryPanel } from './McpDiscoveryPanel'
import { useExtensionCopy } from '../extensions/extension-copy'
import '../extensions/extensions.css'
import './mcp-settings.css'





export function McpSettingsPage({
  servers,
  computerUse,
  onSaveServers,
  onSaveComputerUse,
}: {
  servers: McpServerConfig[]
  computerUse?: GlobalConfig['computerUse']
  onSaveServers: (servers: McpServerConfig[]) => Promise<void>
  onSaveComputerUse?: (
    value: NonNullable<GlobalConfig['computerUse']>,
  ) => Promise<void>
}) {
  const copy = useExtensionCopy()
  return (
    <section className="extension-page" aria-label={copy.mcp}>
      <header className="extension-page-heading">
        <div className="mcp-page-title">
          <h1>{copy.mcp}</h1>
          <InfoTooltip label={copy.mcpHint}>{copy.mcpHint}</InfoTooltip>
        </div>
      </header>
      <McpServersSection
        embedded
        builtinComputerUse={computerUse}
        onSaveBuiltinComputerUse={onSaveComputerUse}
        servers={servers}
        onSave={onSaveServers}
      />
      <McpDiscoveryPanel servers={servers} onImport={onSaveServers} />
    </section>
  )
}

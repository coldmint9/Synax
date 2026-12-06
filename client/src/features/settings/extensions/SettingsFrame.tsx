import type { ReactNode } from 'react'
import { Activity, Archive, Bot, Compass, KeyRound, Sparkles } from '@/shared/ui/icons'
import { FlaskConical, GitPullRequest, Monitor, Plug, Settings2, Wrench } from 'lucide-react'
import { useExtensionCopy } from './extension-copy'
import type { ExtensionKind } from '../../../adapters/transport/extensions'
import './extensions.css'
export type SettingsSection = 'general' | 'archive' | 'analytics' | 'experimental' | 'subagents' | ExtensionKind | 'market' | 'mcpServers' | 'computerUse' | 'llmProviders' | 'gitLab'
export function SettingsFrame({
  section,
  onSelect,
  children,
  projectId,
  projectMode = false,
  back,
}: {
  section: SettingsSection
  onSelect: (section: SettingsSection) => void
  children: ReactNode
  projectId?: string | null
  projectMode?: boolean
  
  back?: ReactNode
}) {
  const copy = useExtensionCopy()
  return (
    <div className="extension-settings-layout">
      <nav className="extension-settings-nav" aria-label={copy.general}>
        {back}
        <p className="extension-nav-title">{copy.settings}</p>
        {!projectMode && <p className="extension-nav-group">{copy.common}</p>}
        <button
          type="button"
          className={section === 'general' ? 'is-selected' : ''}
          aria-current={section === 'general' ? 'page' : undefined}
          onClick={() => onSelect('general')}
        >
          <Settings2 size={16} />
          {projectMode ? copy.project : copy.general}
        </button>
        {!projectMode && (
          <button
            type="button"
            className={section === 'llmProviders' ? 'is-selected' : ''}
            aria-current={section === 'llmProviders' ? 'page' : undefined}
            onClick={() => onSelect('llmProviders')}
          >
            <KeyRound size={16} />
            {copy.llmProviders}
          </button>
        )}
        {!projectMode && (
          <button
            type="button"
            className={section === 'archive' ? 'is-selected' : ''}
            aria-current={section === 'archive' ? 'page' : undefined}
            onClick={() => onSelect('archive')}
          >
            <Archive size={16} />
            {copy.archive}
          </button>
        )}
        {!projectMode && <button type="button" className={section === 'subagents' ? 'is-selected' : ''}
          aria-current={section === 'subagents' ? 'page' : undefined} onClick={() => onSelect('subagents')}>
          <Bot size={16} aria-hidden="true" />{copy.subagents}
        </button>}
        {!projectMode && (
          <button
            type="button"
            className={section === 'analytics' ? 'is-selected' : ''}
            aria-current={section === 'analytics' ? 'page' : undefined}
            onClick={() => onSelect('analytics')}
          >
            <Activity size={16} />
            {copy.analytics}
          </button>
        )}
        {!projectMode && (
          <button
            type="button"
            className={section === 'experimental' ? 'is-selected' : ''}
            aria-current={section === 'experimental' ? 'page' : undefined}
            onClick={() => onSelect('experimental')}
          >
            <FlaskConical size={16} />
            {copy.experimental}
          </button>
        )}
        {!projectMode && (
          <>
            <p className="extension-nav-group">{copy.services}</p>
            {(
              [
                { id: 'computerUse', icon: Monitor },
                { id: 'gitLab', icon: GitPullRequest },
              ] as const
            ).map(({ id, icon: Icon }) => (
              <button
                key={id}
                type="button"
                className={section === id ? 'is-selected' : ''}
                aria-current={section === id ? 'page' : undefined}
                onClick={() => onSelect(id)}
              >
                <Icon size={16} />
                {copy[id]}
              </button>
            ))}
          </>
        )}
        <p className="extension-nav-group">{copy.extensions}</p>
        {(
          [
            { id: 'tool', icon: Wrench },
            { id: 'skill', icon: Sparkles },
            { id: 'mcp', icon: Plug },
            { id: 'market', icon: Compass },
          ] as const
        ).filter(({ id }) => !(projectMode && id === 'mcp')).map(({ id, icon: Icon }) => (
          <button
            key={id}
            type="button"
            className={section === id ? 'is-selected' : ''}
            aria-current={section === id ? 'page' : undefined}
            onClick={() => onSelect(id)}
          >
            <Icon size={16} />
            {copy[id]}
          </button>
        ))}
        {!projectId && (
          <p className="extension-project-hint">{copy.pickProject}</p>
        )}
      </nav>
      <main className="extension-settings-main">{children}</main>
    </div>
  )
}

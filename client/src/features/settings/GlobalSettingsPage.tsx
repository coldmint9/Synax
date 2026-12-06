import { InputOptimizationSettings } from "./components/InputOptimizationSettings";
import { useCallback, useSyncExternalStore } from "react";
import { useSearchParams } from "react-router-dom";
import { useShellStore } from "../../shared/state/shellStore";
import { listen } from "../../shared/core/dom";
import { SettingsFrame, type SettingsSection } from "./extensions/SettingsFrame";
import { SettingsBackButton } from "./components/SettingsBackButton";
import { ExtensionCenter } from "./extensions/ExtensionCenter";
import { useExtensionCopy } from "./extensions/extension-copy";
import { ScrollArea, Spinner } from "@/shared/ui/ui/Display";
import { useConfig } from "./useConfig";
import { useLocale } from "../../shared/hooks/useLocale";
import { AppearanceSection } from "./components/AppearanceSection";
import { LayoutSection } from "./components/LayoutSection";
import { TerminalSettings } from "./components/TerminalSettings";
import { LlmProviderSection } from "./components/LlmProviderSection";
import { OpenConfigFile } from "./components/OpenConfigFile";
import { WebSearchSettings } from "./components/WebSearchSettings";
import { MemorySettings } from "./components/MemorySettings";
import { SessionArchiveSettings } from "./components/SessionArchiveSettings";
import { McpSettingsPage } from "./mcp/McpSettingsPage";
import { ComputerUseGlobalSettings } from "./components/ComputerUseGlobalSettings";
import { AnalyticsSettings } from "./components/AnalyticsSettings";
import { SubagentSettings } from "./components/SubagentSettings";
import { SuperModelPoolSection } from "./components/SuperModelPoolSection";
import { FlowRouterSection } from "./components/FlowRouterSection";
import { GitLabSettings } from './components/GitLabSettings';


const VISIBILITY_SNAPSHOT = 0;
function visibilitySnapshot(): number {
  return VISIBILITY_SNAPSHOT;
}

export default function GlobalSettingsPage() {
  const { globalConfig, providers, reload, updateGlobalConfig } = useConfig();
  const { t, locale } = useLocale();
  const copy = useExtensionCopy();
  const projectId = useShellStore(state => state.currentProjectId);
  const [params, setParams] = useSearchParams();
  const selected = params.get('section') ?? 'general';
  const section: SettingsSection = ['archive', 'analytics', 'experimental', 'subagents', 'tool', 'skill', 'mcp', 'market', 'mcpServers', 'computerUse', 'llmProviders', 'gitLab'].includes(selected) ? selected as SettingsSection : 'general';
  const select = (value: SettingsSection) => setParams(previous => { const next = new URLSearchParams(previous); next.set('section', value); return next; });
  const goToProviders = () => select('llmProviders');

  
  
  
  const subscribeVisibility = useCallback((_notify: () => void) => {
    const stop = listen(document, "visibilitychange", () => {
      if (document.visibilityState === "visible") reload();
    });
    return () => stop?.();
  }, [reload]);
  useSyncExternalStore(subscribeVisibility, visibilitySnapshot, visibilitySnapshot);

  
  if (!globalConfig) {
    return (
      <div className="flex h-full items-center justify-center">
        <Spinner size="sm" />
      </div>
    );
  }

  return (
    <ScrollArea className="settings-scroll-viewport">
      <div className="settings-scroll-content">
        <SettingsFrame section={section} onSelect={select} projectId={projectId} back={<SettingsBackButton projectId={projectId} />}>
          {section === 'gitLab' ? <GitLabSettings config={globalConfig} onUpdate={updateGlobalConfig} /> : section === "subagents" ? (
            <div className="settings-page settings-page--stacked">
              <SubagentSettings globalConfig={globalConfig} providers={providers} />
              <SuperModelPoolSection
                config={globalConfig}
                onUpdate={updateGlobalConfig}
              />
            </div>
          ) : section === "experimental" ? (
            <div className="settings-page">
              <header className="settings-page__head">
                <h1 className="settings-page__title">{copy.experimental}</h1>
              </header>
              <div className="settings-page__sections">
                <MemorySettings
                  config={globalConfig}
                  onUpdate={updateGlobalConfig}
                />
                <FlowRouterSection
                  config={globalConfig}
                  providers={providers}
                  onUpdate={updateGlobalConfig}
                />
              </div>
            </div>
          ) : section === "archive" ? (
            <SessionArchiveSettings config={globalConfig} onUpdate={updateGlobalConfig} />
          ) : section === "analytics" ? (
            <AnalyticsSettings />
          ) : section === "llmProviders" ? (
            <div className="space-y-8">
              <LlmProviderSection
                config={globalConfig}
                providers={providers}
                onUpdate={updateGlobalConfig}
                onReload={reload}
              />
            </div>
          ) : section === "mcp" || section === "mcpServers" ? (
            <McpSettingsPage
              key="global-mcp"
              servers={globalConfig.mcpServers}
              computerUse={globalConfig.computerUse}
              onSaveServers={async servers => { await updateGlobalConfig({ mcpServers: servers }); }}
              onSaveComputerUse={async computerUse => { await updateGlobalConfig({ computerUse }); }}
            />
          ) : section === "computerUse" ? (
            <ComputerUseGlobalSettings
              value={globalConfig.computerUse}
              locale={locale}
              providers={providers}
              onConfigureProvider={goToProviders}
              onUpdate={updateGlobalConfig}
            />
          ) : section !== "general" ? (projectId ? <ExtensionCenter key={`${projectId}:${section}`} projectId={projectId} section={section} onNavigate={select} /> : <p className="extension-project-hint">{copy.pickProject}</p>) : (
            <div className="settings-page">
              <header className="settings-page__head">
                <h1 className="settings-page__title">{t("settingsSystemConfig")}</h1>
                <OpenConfigFile />
              </header>
              <div className="settings-page__sections">
                <AppearanceSection />
                <LayoutSection />
                <TerminalSettings
                  configuredPath={globalConfig.terminalShellPath}
                  onUpdate={updateGlobalConfig}
                />
                <InputOptimizationSettings
                  config={globalConfig}
                  onUpdate={updateGlobalConfig}
                />
                <WebSearchSettings
                  config={globalConfig}
                  onUpdate={updateGlobalConfig}
                  onReload={reload}
                />
              </div>
            </div>
          )}
        </SettingsFrame>
      </div>
    </ScrollArea>
  );
}

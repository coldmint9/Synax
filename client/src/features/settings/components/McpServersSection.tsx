import { useRef, useState } from "react";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogBody, DialogFooter } from "@/shared/ui/ui/Dialog";
import { Button } from "@/shared/ui/ui/Button";
import { Switch } from "@/shared/ui/ui/Toggle";
import { Plus, Wifi } from "@/shared/ui/icons";
import { Plug } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { ExtensionControls } from '../../../shared/ui/extensions/ExtensionControls';
import { UninstallDialog } from '../../../shared/ui/extensions/UninstallDialog';
import { SettingsCard } from "./SettingsCard";
import { SaveIndicator } from "./SaveIndicator";
import { ReducedMotionConfig, spring, transition as motionTransition, useTempoTransition } from "../../../shared/design/animateMotion";
import { configApi } from "../../../adapters/transport/config";
import type {
  GlobalConfig,
  McpServerConfig,
} from "../../../shared/contracts/config";
import { useLocale } from "../../../shared/hooks/useLocale";
import { BuiltinMcpSection } from "./BuiltinMcpSection";
import { McpConfigFields } from "../extensions/McpConfigFields";
import { createMcpDraft, readMcpDraft, type McpDraft } from "../extensions/mcp-draft";
import { LoadingIcon } from "@/shared/ui/ui/LoadingIcon";

interface Props {
  builtinComputerUse?: GlobalConfig["computerUse"];
  onSaveBuiltinComputerUse?: (value: NonNullable<GlobalConfig["computerUse"]>) => Promise<void>;
  projectId?: string;
  
  config?: GlobalConfig;
  
  servers?: McpServerConfig[];
  onUpdate?: (patch: Record<string, unknown>) => Promise<void>;
  onSave?: (servers: McpServerConfig[]) => Promise<void>;
  title?: string;
  description?: string;
  
  embedded?: boolean;
}

type Editing = {
  id: string;
  existing?: McpServerConfig;
  draft: McpDraft;
};

function randomId(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto)
    return `mcp-${crypto.randomUUID().slice(0, 8)}`;
  return `mcp-${Date.now().toString(36)}`;
}

function serverTarget(server: McpServerConfig): string {
  if (server.description) return server.description
  if (server.transport === "http") return server.url ?? ""
  return [server.command, ...(server.args ?? [])].filter(Boolean).join(" ")
}


const NO_SERVERS: McpServerConfig[] = [];

export function McpServersSection(props: Props) {
  
  
  return <McpServersContent key={props.projectId ?? ""} {...props} />;
}

function McpServersContent({
  builtinComputerUse,
  onSaveBuiltinComputerUse,
  config,
  servers: initialServers,
  onUpdate,
  onSave,
  title,
  description,
  embedded = false,
}: Props) {
  const { t } = useLocale();
  const rowMove = useTempoTransition(spring.reflow);
  const rowFade = useTempoTransition(motionTransition.fade);
  const serversProp = initialServers ?? config?.mcpServers ?? NO_SERVERS;
  const [servers, setServers] = useState<McpServerConfig[]>(serversProp);
  const [syncedServersProp, setSyncedServersProp] = useState(serversProp);
  
  
  if (syncedServersProp !== serversProp) {
    setSyncedServersProp(serversProp);
    setServers(serversProp);
  }
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [editing, setEditing] = useState<Editing | null>(null);
  const savingRef = useRef(false);
  const [pendingUninstall, setPendingUninstall] = useState<McpServerConfig | null>(null);
  const [testingId, setTestingId] = useState<string | null>(null);
  const [testMessages, setTestMessages] = useState<Record<string, string>>({});

  async function persist(next: McpServerConfig[]): Promise<boolean> {
    if (savingRef.current) return false;
    savingRef.current = true;
    setSaving(true);
    setSaveError(null);
    try {
      if (onSave) await onSave(next);
      else if (onUpdate) await onUpdate({ mcpServers: next });
      setServers(next);
      setSaved(true);
      setTimeout(() => setSaved(false), 1200);
      return true;
    } catch (err) {
      setSaveError(
        err instanceof Error ? err.message : t("settingsMcpSaveFailed"),
      );
      return false;
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }

  async function handleTest(server: McpServerConfig) {
    setTestingId(server.id);
    setTestMessages((m) => ({ ...m, [server.id]: t("settingsMcpConnecting") }));
    try {
      const result = await configApi.testMcpServer(server);
      if (result.ok) {
        setTestMessages((m) => ({
          ...m,
          [server.id]: t("settingsMcpConnectedTools", {
            count: result.tools.length,
            tools:
              result.tools
                .slice(0, 8)
                .map((tool) => tool.name)
                .join(", ") || "—",
          }),
        }));
      } else {
        setTestMessages((m) => ({
          ...m,
          [server.id]: `✗ ${result.error ?? t("settingsMcpConnectionFailed")}`,
        }));
      }
    } catch (err) {
      setTestMessages((m) => ({
        ...m,
        [server.id]: `✗ ${err instanceof Error ? err.message : t("settingsMcpConnectionFailed")}`,
      }));
    } finally {
      setTestingId(null);
    }
  }

  function handleToggleEnabled(server: McpServerConfig, enabled: boolean) {
    const next = servers.map((s) =>
      s.id === server.id
        ? {
            ...s,
            enabled,
            
            
            ...(s.builtin ? { enabledIntent: enabled } : {}),
          }
        : s,
    );
    void persist(next);
  }

  function startAdding() {
    setSaveError(null);
    setEditing({ id: randomId(), draft: createMcpDraft() });
  }

  function startEditing(server: McpServerConfig) {
    setSaveError(null);
    setEditing({ id: server.id, existing: server, draft: createMcpDraft(server) });
  }

  function draftToServer(current: Editing): McpServerConfig {
    const { mcp } = readMcpDraft(current.draft, current.id);
    return {
      ...mcp,
      enabled: current.draft.manual.enabled !== false,
      ...(current.existing?.builtin ? { builtin: true } : {}),
    };
  }

  function updateDraft(draft: McpDraft) {
    if (!editing) return;
    setEditing({ ...editing, draft });
    setSaveError(null);
    setTestMessages((messages) => {
      if (messages[editing.id] === undefined) return messages;
      const next = { ...messages };
      delete next[editing.id];
      return next;
    });
  }

  async function handleTestDraft() {
    if (!editing) return;
    setSaveError(null);
    let server: McpServerConfig;
    try {
      server = draftToServer(editing);
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : t("settingsMcpSaveFailed"));
      return;
    }
    await handleTest(server);
  }

  async function handleSaveDraft() {
    if (!editing) return;
    setSaveError(null);
    let configDraft: McpServerConfig;
    try {
      configDraft = draftToServer(editing);
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : t("settingsMcpSaveFailed"));
      return;
    }
    const next = servers.some((s) => s.id === editing.id)
      ? servers.map((s) => (s.id === editing.id ? configDraft : s))
      : [...servers, configDraft];
    if (await persist(next)) {
      setTestMessages((messages) => {
        if (messages[editing.id] === undefined) return messages;
        const rest = { ...messages };
        delete rest[editing.id];
        return rest;
      });
      setEditing(null);
    }
  }

  async function handleDelete(id: string) {
    if (await persist(servers.filter((s) => s.id !== id))) {
      setPendingUninstall(null);
      if (editing?.id === id) setEditing(null);
    }
  }

  const editingExisting = Boolean(
    editing && servers.some((s) => s.id === editing.id),
  );
  const draftReady = editing
    ? editing.draft.method === "json"
      ? Boolean(editing.draft.json.trim())
      : Boolean(
          editing.draft.manual.transport === "http"
            ? editing.draft.manual.url.trim()
            : editing.draft.manual.command.trim(),
        )
    : false;

  const headingActions = (
    <div className="flex items-center gap-2">
      <SaveIndicator saving={saving} saved={saved} error={saveError} />
      <Button
        size="sm"
        variant="secondary"
        disabled={saving}
        onClick={startAdding}
      >
        <Plus size={12} />
        {t("settingsMcpAddServer")}
      </Button>
    </div>
  );
  const body = (
    <>
      {onSaveBuiltinComputerUse && <BuiltinMcpSection value={builtinComputerUse} onSave={onSaveBuiltinComputerUse} />}
      {servers.length === 0 && !editing && !onSaveBuiltinComputerUse && (
        <p className="settings-note">{t("settingsMcpEmpty")}</p>
      )}
      <ReducedMotionConfig>
      <ul className="mcp-server-list">
        <AnimatePresence initial={false} mode="popLayout">
        {servers.map((server) => (
          <motion.li
            key={server.id}
            className="extension-row"
            layout="position"
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0, transition: { ...rowMove, opacity: rowFade } }}
            exit={{ opacity: 0, scale: 0.96, transition: rowFade }}
            transition={rowMove}
          >
            <div className="extension-row-open">
              <span className="extension-row-icon"><Plug size={17} strokeWidth={1.6} /></span>
              <span className="extension-row-copy">
                <span className="extension-row-title">
                  <strong title={server.name}>{server.name}</strong>
                  {server.builtin && <small>{t('settingsMcpBuiltin')}</small>}
                </span>
                <span className="extension-row-description" title={serverTarget(server)}>
                  {serverTarget(server)}
                </span>
                {testMessages[server.id] && (
                  <span role="status" className="extension-row-source">{testMessages[server.id]}</span>
                )}
                {server.preparing && (
                  <span role="status" className="extension-row-source">
                    {t('settingsMcpPreparing')}
                  </span>
                )}
                {server.unavailableReason && (
                  <span role="status" className="extension-row-source">
                    {t('settingsMcpUnavailable', { reason: server.unavailableReason })}
                  </span>
                )}
              </span>
            </div>
            <div className="extension-row-actions">
              <ExtensionControls name={server.name} enabled={server.enabled !== false} busy={saving}
                onToggle={(enabled) => handleToggleEnabled(server, enabled)}
                actions={[
                  ...(server.builtin ? [] : [
                    { id: 'edit', label: t('settingsMcpEdit'), onAction: () => startEditing(server) },
                  ]),
                  { id: 'test', label: t(testingId === server.id ? 'settingsMcpConnecting' : 'settingsMcpTest'), disabled: testingId !== null || server.preparing === true || (!server.command && server.transport !== 'http'), onAction: () => void handleTest(server) },
                  ...(server.builtin ? [] : [
                    { id: 'uninstall', label: t('settingsMcpDelete'), danger: true, onAction: () => { setSaveError(null); setPendingUninstall(server); } },
                  ]),
                ]} />
            </div>
          </motion.li>
        ))}
        </AnimatePresence>
      </ul>
      </ReducedMotionConfig>

      <UninstallDialog name={pendingUninstall?.name ?? null} description={t('mcpUninstallHint')}
        busy={saving} error={saveError} onCancel={() => setPendingUninstall(null)}
        onConfirm={() => { if (pendingUninstall) void handleDelete(pendingUninstall.id); }} />
      <Dialog
        open={Boolean(editing)}
        onClose={() => { if (!saving) setEditing(null); }}
      >
        <>
          <DialogContent size="lg">
              {editing && (
                <>
                  <DialogHeader>
                    <DialogTitle>
                      {editingExisting
                        ? t("settingsMcpEditTitle")
                        : t("settingsMcpAddTitle")}
                    </DialogTitle>
                  </DialogHeader>
                  <DialogBody>
                    <fieldset disabled={saving} className="extension-form">
                      <McpConfigFields
                        autoFocus
                        draft={editing.draft}
                        onChange={updateDraft}
                      />
                      <div className="flex items-center gap-2">
                        <Switch
                          size="md"
                          aria-label={t("settingsMcpInstallEnabled")}
                          checked={editing.draft.manual.enabled !== false}
                          onChange={(checked) => updateDraft({
                            ...editing.draft,
                            manual: {
                              ...editing.draft.manual,
                              enabled: Boolean(checked),
                            },
                          })}
                        />
                        <span className="text-xs text-foreground">
                          {t("settingsMcpInstallEnabled")}
                        </span>
                      </div>
                      {saveError && (
                        <p role="alert" className="text-xs text-destructive">
                          {saveError}
                        </p>
                      )}
                      {testMessages[editing.id] && (
                        <p
                          role="status"
                          className="text-xs text-muted-foreground"
                        >
                          {testMessages[editing.id]}
                        </p>
                      )}
                    </fieldset>
                  </DialogBody>
                  <DialogFooter>
                    <fieldset
                      disabled={saving}
                      className="flex flex-wrap items-center justify-end gap-2"
                    >
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={saving}
                        onClick={() => setEditing(null)}
                      >
                        {t("settingsMcpClose")}
                      </Button>
                      <Button
                        size="sm"
                        variant="secondary"
                        disabled={!draftReady || testingId !== null}
                        onClick={() => void handleTestDraft()}
                      >
                        {testingId === editing.id ? (
                          <LoadingIcon size={12} />
                        ) : (
                          <Wifi size={12} />
                        )}
                        {t("settingsMcpTest")}
                      </Button>
                      <Button
                        size="sm"
                        pending={saving}
                        onClick={() => void handleSaveDraft()}
                      >
                        {editingExisting
                          ? t("settingsMcpSave")
                          : t("settingsMcpInstallAction")}
                      </Button>
                    </fieldset>
                  </DialogFooter>
                </>
              )}
          </DialogContent>
        </>
      </Dialog>
    </>
  );
  if (embedded)
    return (
      <div className="mcp-embedded-pane">
        <div className="mcp-embedded-toolbar">{headingActions}</div>
        {body}
      </div>
    );
  return (
    <SettingsCard
      title={title ?? t("settingsMcpTitle")}
      description={description ?? t("settingsMcpDesc")}
      icon={Plug}
      trailing={headingActions}
    >
      {body}
    </SettingsCard>
  );
}

import { InfoTooltip } from "@/shared/ui/ui/InfoTooltip";
import { useCallback, useMemo, useState } from "react";
import { Bot, Pencil, Plus, Trash2 } from "@/shared/ui/icons";
import { Button } from "@/shared/ui/ui/Button";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogBody, DialogFooter } from "@/shared/ui/ui/Dialog";
import { Description, Field, FieldError, Input, Label, TextArea } from "@/shared/ui/ui/Field";
import { Select } from "@/shared/ui/ui/Select";
import { Switch } from "@/shared/ui/ui/Toggle";
import { subagentsApi, type CustomSubagent, type CustomSubagentInput } from "../../../adapters/transport/subagents";
import { useLocale } from "../../../shared/hooks/useLocale";
import type { GlobalConfig, ProviderDef } from "../../../shared/contracts/config";
import { buildAgentModelOptions } from "../../agent-workspace/composer/modelSelection";
import { modelOptionLabel } from "../lib/providerPresets";
import { SettingsCard } from "./SettingsCard";

export function SubagentSettings({ globalConfig = null, providers = [] }: {
  globalConfig?: GlobalConfig | null;
  providers?: ProviderDef[];
}) {
  const zh = useLocale().locale === "zh";
  const [items, setItems] = useState<CustomSubagent[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [editor, setEditor] = useState<CustomSubagent | "new" | null>(null);
  const [removing, setRemoving] = useState<CustomSubagent | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const load = useCallback(async () => {
    setLoading(true); setError("");
    try { setItems((await subagentsApi.list()).items); }
    catch (err) { setError(err instanceof Error ? err.message : String(err)); }
    finally { setLoading(false); }
  }, []);
  
  
  const attachList = useCallback((node: HTMLElement | null) => {
    if (node) void load();
  }, [load]);
  const save = async (input: CustomSubagentInput) => {
    const { item } = editor === "new" ? await subagentsApi.create(input) : await subagentsApi.update(editor!.id, input);
    setItems(current => [...current.filter(value => value.id !== item.id), item].sort((a, b) => a.name.localeCompare(b.name)));
    setEditor(null); setNotice(zh ? "子代理已保存，可在输入框中选择。" : "Subagent saved. Select it in the composer.");
  };
  const remove = async () => {
    if (!removing) return;
    setBusy(true); setError("");
    try {
      await subagentsApi.remove(removing.id);
      setItems(current => current.filter(item => item.id !== removing.id));
      setRemoving(null); setNotice(zh ? "子代理已删除。" : "Subagent deleted.");
    } catch (err) { setError(err instanceof Error ? err.message : String(err)); }
    finally { setBusy(false); }
  };
  return <>
    <header className="settings-page__head" ref={attachList}>
      <div className="flex min-w-0 items-center gap-1.5">
        <h1 className="settings-page__title">{zh ? "子代理" : "Subagents"}</h1>
        <InfoTooltip label={zh ? "子代理说明" : "About subagents"}>{zh ? "在输入框中选择角色后由主代理委派；未选择时自动配置，并继承会话授权。" : "Select a role in the composer to delegate. Otherwise agents are configured automatically with session permissions."}</InfoTooltip>
      </div>
      <Button variant="primary" size="sm" onClick={() => { setError(""); setEditor("new"); }}><Plus size={13} aria-hidden="true" />{zh ? "新建子代理" : "New subagent"}</Button>
    </header>
    <div className="settings-page__sections">
      <SettingsCard
        title={zh ? "自定义子代理" : "Custom subagents"}
        description={zh ? "可复用的角色：说明职责与交付要求，主代理按需委派。" : "Reusable roles: describe the duties and deliverables the primary agent delegates."}
        icon={Bot}
      >
        {notice && <p role="status" className="settings-note">{notice}</p>}
        {error && <div role="alert" className="settings-note flex flex-wrap items-center gap-2 text-destructive">{error}<Button size="xs" onClick={() => void load()}>{zh ? "重试" : "Retry"}</Button></div>}
        {loading ? <p role="status" className="settings-note">{zh ? "正在加载…" : "Loading…"}</p> : !items.length ?
          <div className="flex items-center gap-2.5 px-4 py-3.5"><Bot size={15} className="shrink-0 text-muted-foreground" aria-hidden="true" /><p className="text-xs text-muted-foreground">{zh ? "还没有自定义子代理" : "No custom subagents yet"}</p></div> :
          <ul className="settings-list">{items.map(item => <li key={item.id} className="settings-item">
            <div className="flex items-center gap-3 px-3 py-2">
              <Bot size={15} className="shrink-0 text-muted-foreground" aria-hidden="true" />
              <div className="min-w-0 flex-1">
                <div className="flex min-w-0 items-center gap-2">
                  <h3 className="truncate text-[13px] font-medium text-foreground" title={item.name}>{item.name}</h3>
                  {!item.enabled && <span className="settings-chip settings-chip--muted shrink-0">{zh ? "已停用" : "Disabled"}</span>}
                </div>
                <p className="mt-0.5 truncate text-[11px] leading-4 text-muted-foreground" title={item.description}>{item.description}</p>
              </div>
              <div className="hidden shrink-0 items-center gap-2 text-[10px] text-muted-foreground md:flex">
                <span>{item.access === "read-only" ? (zh ? "只读" : "Read-only") : (zh ? "继承授权" : "Inherits permissions")}</span>
                {item.model && <span className="max-w-40 truncate font-mono" title={item.model}>{item.model}</span>}
              </div>
              <div className="flex shrink-0 items-center gap-1">
                <Button variant="ghost" size="xs" iconOnly aria-label={`${zh ? "编辑" : "Edit"} ${item.name}`} onClick={() => setEditor(item)}><Pencil size={13} /></Button>
                <Button variant="ghost" size="xs" iconOnly aria-label={`${zh ? "删除" : "Delete"} ${item.name}`} onClick={() => { setError(""); setRemoving(item); }}><Trash2 size={13} /></Button>
              </div>
            </div>
          </li>)}</ul>}
      </SettingsCard>
    </div>
    {editor && <SubagentEditor key={editor === "new" ? "new" : editor.id} value={editor === "new" ? undefined : editor} globalConfig={globalConfig} providers={providers} onSave={save} onClose={() => setEditor(null)} />}
    <Dialog open={Boolean(removing)} onClose={() => { if (!busy) setRemoving(null); }}><DialogContent size="sm">
      <DialogHeader><DialogTitle>{zh ? "删除子代理？" : "Delete subagent?"}</DialogTitle></DialogHeader>
      <DialogBody><p className="text-sm text-muted-foreground">{zh ? `删除“${removing?.name ?? ""}”后，它将不再出现在输入框选项中。已启动的任务保留原配置。` : `“${removing?.name ?? ""}” will no longer be available in the composer. Running tasks keep their saved configuration.`}</p>{error && <p role="alert" className="mt-3 text-sm text-destructive">{error}</p>}</DialogBody>
      <DialogFooter><Button disabled={busy} onClick={() => setRemoving(null)}>{zh ? "取消" : "Cancel"}</Button><Button variant="danger" pending={busy} onClick={() => void remove()}>{zh ? "删除" : "Delete"}</Button></DialogFooter>
    </DialogContent></Dialog>
  </>;
}

function SubagentEditor({ value, globalConfig, providers, onSave, onClose }: {
  value?: CustomSubagent;
  globalConfig: GlobalConfig | null;
  providers: ProviderDef[];
  onSave: (input: CustomSubagentInput) => Promise<void>;
  onClose: () => void;
}) {
  const zh = useLocale().locale === "zh";
  const [form, setForm] = useState<CustomSubagentInput>(() => ({ name: value?.name ?? "", description: value?.description ?? "", instructions: value?.instructions ?? "",
    access: value?.access ?? "inherit", enabled: value?.enabled ?? true, model: value?.model, thinkingMode: value?.thinkingMode }));
  const [capabilities, setCapabilities] = useState(value?.capabilities?.join("\n") ?? "");
  const [writeScope, setWriteScope] = useState(value?.writeScope?.join("\n") ?? "");
  const [skillIds, setSkillIds] = useState(value?.skillIds?.join("\n") ?? "");
  const [mcpIds, setMcpIds] = useState(value?.mcpServerIds?.join("\n") ?? "");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [attempted, setAttempted] = useState(false);
  
  
  const focusAlert = useCallback((node: HTMLParagraphElement | null) => {
    node?.focus();
  }, []);
  
  const modelOptions = useMemo(() => {
    const seen = new Map<string, string>();
    for (const model of buildAgentModelOptions(globalConfig, providers).apiModels) {
      const ref = `${model.providerId}/${model.modelId}`;
      if (!seen.has(ref)) seen.set(ref, modelOptionLabel(providers, model.providerId, model.label));
    }
    if (form.model && !seen.has(form.model)) seen.set(form.model, `${form.model} (${zh ? "不可用" : "unavailable"})`);
    return [...seen].map(([ref, label]) => ({ value: ref, label }));
  }, [form.model, globalConfig, providers, zh]);
  const lines = (text: string) => text.trim() ? [...new Set(text.split(/[\n,]/).map(item => item.trim()).filter(Boolean))] : undefined;
  const submit = async (event: React.FormEvent) => {
    event.preventDefault(); setAttempted(true); setError("");
    if (!form.name.trim() || !form.description.trim() || !form.instructions.trim()) { setError(zh ? "请填写名称、用途和指令。" : "Provide a name, purpose and instructions."); return; }
    setSaving(true);
    try { await onSave({ ...form, model: form.model?.trim() || undefined, capabilities: lines(capabilities), writeScope: lines(writeScope), skillIds: lines(skillIds), mcpServerIds: lines(mcpIds) }); }
    catch (err) { setError(err instanceof Error ? err.message : String(err)); }
    finally { setSaving(false); }
  };
  return <Dialog open onClose={() => { if (!saving) onClose(); }}><DialogContent size="lg">
    <form onSubmit={event => void submit(event)} noValidate className="flex min-h-0 flex-col gap-4">
      <DialogHeader><DialogTitle>{value ? (zh ? "编辑子代理" : "Edit subagent") : (zh ? "新建子代理" : "New subagent")}</DialogTitle></DialogHeader>
      <DialogBody className="max-h-[65dvh] space-y-3 overflow-y-auto">
        {error && <p key={error} ref={focusAlert} tabIndex={-1} role="alert" className="text-sm text-destructive">{error}</p>}
        <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)]">
          {([['name', zh ? '名称' : 'Name', 80], ['description', zh ? '用途' : 'Purpose', 500]] as const).map(([key, label, max]) =>
            <Field key={key} invalid={attempted && !form[key].trim()}><Label>{label}</Label><Input autoFocus={key === "name"} maxLength={max} value={form[key]} disabled={saving} onChange={event => setForm(current => ({ ...current, [key]: event.target.value }))} />
              {attempted && !form[key].trim() && <FieldError>{zh ? "此项必填" : "Required"}</FieldError>}</Field>)}
        </div>
        <Field invalid={attempted && !form.instructions.trim()}><Label>{zh ? "工作指令" : "Instructions"}</Label><TextArea rows={4} maxLength={16_000} disabled={saving} value={form.instructions} onChange={event => setForm(current => ({ ...current, instructions: event.target.value }))} placeholder={zh ? "描述职责、处理方式和交付要求…" : "Describe the role, approach and deliverables…"} />
          {attempted && !form.instructions.trim() && <FieldError>{zh ? "此项必填" : "Required"}</FieldError>}</Field>
        <details className="rounded-lg border border-border p-3"><summary className="cursor-pointer text-xs font-medium">{zh ? "高级配置（可选）" : "Advanced configuration (optional)"}</summary><div className="mt-3 grid gap-3 sm:grid-cols-2">
          {modelOptions.length > 0 && <Select className="sm:col-span-2" label={zh ? "模型" : "Model"} value={form.model ?? ""} disabled={saving}
            onChange={model => setForm(current => ({ ...current, model: model || undefined }))}
            options={[{ value: "", label: zh ? "继承主代理模型" : "Inherit the primary agent’s model" }, ...modelOptions]} />}
          <Select label={zh ? "思考模式" : "Thinking mode"} value={form.thinkingMode ?? "inherit"} disabled={saving} onChange={value => setForm(current => ({ ...current, thinkingMode: value === "inherit" || !value ? undefined : value }))}
            options={[{ value: "inherit", label: zh ? "继承主代理" : "Inherit" }, { value: "fast", label: zh ? "快速" : "Fast" }, { value: "standard", label: zh ? "标准" : "Standard" }, { value: "deep", label: zh ? "深入" : "Deep" }]} />
          {([{ label: zh ? "工具 ID" : "Tool IDs", value: capabilities, set: setCapabilities, hint: zh ? "每行一个；留空由主代理自动分配。" : "One per line; leave empty for automatic configuration." },
            { label: zh ? "写入范围" : "Write scope", value: writeScope, set: setWriteScope, hint: zh ? "项目内的相对文件或目录，每行一个。设置后仅使用文件工具写入。" : "Workspace-relative files or directories, one per line. Scoped writes use native file tools." },
            { label: zh ? "技能 ID" : "Skill IDs", value: skillIds, set: setSkillIds, hint: zh ? "每行一个；留空继承主代理已配置的技能。" : "One per line; leave empty to inherit assigned skills." },
            { label: zh ? "MCP 服务器 ID" : "MCP server IDs", value: mcpIds, set: setMcpIds, hint: zh ? "每行一个；留空继承主代理已连接的服务。" : "One per line; leave empty to inherit connected services." }]).map(field =>
              <Field key={field.label}><Label>{field.label}</Label><TextArea rows={2} value={field.value} disabled={saving} onChange={event => field.set(event.target.value)} /><Description>{field.hint}</Description></Field>)}
        </div></details>
        <div className="grid gap-3 sm:grid-cols-2">
          <Select label={zh ? "权限范围" : "Access"} value={form.access ?? "inherit"} disabled={saving} onChange={value => setForm(current => ({ ...current, access: value ?? "inherit" }))}
            options={[{ value: "inherit", label: zh ? "继承当前会话授权" : "Inherit session permissions" }, { value: "read-only", label: zh ? "只读分析" : "Read-only analysis" }]} />
          <Field className="grid-cols-[minmax(0,1fr)_auto] items-center"><Label>{zh ? "在输入框中可选" : "Available in the composer"}</Label><Switch disabled={saving} checked={form.enabled ?? true} onChange={enabled => setForm(current => ({ ...current, enabled }))} /></Field>
        </div>
      </DialogBody>
      <DialogFooter><Button disabled={saving} onClick={onClose}>{zh ? "取消" : "Cancel"}</Button><Button type="submit" variant="primary" pending={saving}>{zh ? "保存" : "Save"}</Button></DialogFooter>
    </form>
  </DialogContent></Dialog>;
}

import { useCallback, useMemo, useState } from "react";
import { Gauge, Layers, Route, X } from "@/shared/ui/icons";
import {
  SUPER_DEFAULT_MAX_CONCURRENT,
  SUPER_MIN_CONCURRENT,
  SUPER_DEFAULT_MAX_NODES,
  SUPER_MIN_MAX_NODES,
  normalizeSuperConcurrency,
  SUPER_MODEL_TAGS,
  SUPER_TASK_TYPES,
  SUPER_DEFAULT_CONFIG,
  type SuperCodingConfig,
  type SuperModelOption,
  type SuperModelTag,
  type SuperTaskType,
} from "../../../../../packages/contracts/super-coding";
import { Button } from "@/shared/ui/ui/Button";
import { Switch } from "@/shared/ui/ui/Toggle";
import type { GlobalConfig } from "../../../shared/contracts/config";
import { useAutoSave } from "../useAutoSave";
import { SettingsCard } from "./SettingsCard";

interface Props {
  config: GlobalConfig;
  onUpdate: (patch: Record<string, unknown>) => Promise<void>;
}

const TASK_LABEL: Record<SuperTaskType, string> = {
  explore: "探索",
  design: "设计",
  implement: "实现",
  review: "审查",
  verify: "验证",
  docs: "文档",
};

const TAG_LABEL: Record<SuperModelTag, string> = {
  "deep-reasoning": "深度推理",
  "fast-edit": "快速改写",
  "long-context": "长上下文",
  "tool-use": "工具调用",
  cheap: "低成本",
  vision: "视觉",
};

const FIELD_CLASS =
  "h-7 w-full min-w-0 rounded-lg border border-border/70 bg-card px-2 text-[11px] text-foreground shadow-inner focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring disabled:opacity-50";

function normalize(config: GlobalConfig): SuperCodingConfig {
  const stored = { ...SUPER_DEFAULT_CONFIG, ...(config.superCoding ?? {}) };
  
  
  return {
    ...stored,
    maxConcurrent: normalizeSuperConcurrency(stored.maxConcurrent),
  };
}





function parseWholeInput(text: string): number | null {
  if (!/^\d+$/.test(text)) return null;
  const value = Number(text);
  return Number.isSafeInteger(value) ? value : null;
}

const EMPTY_POOL_HINT = "至少启用一个模型，或移除全部模型以跟随主会话";








function pruneUnroutable(config: SuperCodingConfig): SuperCodingConfig {
  const routable = new Set(
    config.models
      .filter((model) => model.enabled !== false)
      .map((model) => model.id),
  );
  const routes = config.routes.filter((route) => routable.has(route.model));
  const defaultModel = routable.has(config.defaultModel)
    ? config.defaultModel
    : "";
  if (
    routes.length === config.routes.length &&
    defaultModel === config.defaultModel
  )
    return config;
  return { ...config, routes, defaultModel };
}





export function SuperModelPoolSection({ config, onUpdate }: Props) {
  const [draft, setDraft] = useState<SuperCodingConfig>(() =>
    pruneUnroutable(normalize(config)),
  );
  
  
  
  const [nodeText, setNodeText] = useState(() => String(draft.maxNodes));
  const [concurrencyText, setConcurrencyText] = useState(() =>
    String(draft.maxConcurrent),
  );

  const available = useMemo(
    () =>
      config.providers.flatMap((provider) =>
        provider.models.map((model) => ({
          id: `${provider.id}/${model.id}`,
          label: `${provider.label} · ${model.label}`,
        })),
      ),
    [config.providers],
  );

  const enabled = draft.models.filter((model) => model.enabled);
  const addable = available.filter(
    (item) => !draft.models.some((model) => model.id === item.id),
  );
  
  
  const persist = useCallback(
    async (next: SuperCodingConfig) => {
      if (next.models.length > 0 && !next.models.some((model) => model.enabled))
        throw new Error(EMPTY_POOL_HINT);
      await onUpdate({ superCoding: next });
    },
    [onUpdate],
  );
  const { save, error } = useAutoSave(persist, { debounceMs: 400 });

  
  const patchDraft = (next: Partial<SuperCodingConfig>) => {
    const merged = pruneUnroutable({ ...draft, ...next });
    setDraft(merged);
    save(merged);
  };

  
  const commitNodeBudget = () => {
    const parsed = parseWholeInput(nodeText);
    const next =
      parsed === null
        ? SUPER_DEFAULT_MAX_NODES
        : Math.max(SUPER_MIN_MAX_NODES, parsed);
    setNodeText(String(next));
    if (next !== draft.maxNodes) patchDraft({ maxNodes: next });
  };

  const commitConcurrency = () => {
    const parsed = parseWholeInput(concurrencyText);
    const next =
      parsed === null
        ? SUPER_DEFAULT_MAX_CONCURRENT
        : normalizeSuperConcurrency(parsed);
    setConcurrencyText(String(next));
    if (next !== draft.maxConcurrent) patchDraft({ maxConcurrent: next });
  };

  const updateModel = (id: string, update: Partial<SuperModelOption>) => {
    patchDraft({
      models: draft.models.map((model) =>
        model.id === id ? { ...model, ...update } : model,
      ),
    });
  };

  const addModel = (id: string) => {
    if (!id || draft.models.some((model) => model.id === id)) return;
    const option = available.find((item) => item.id === id);
    patchDraft({
      models: [
        ...draft.models,
        {
          id,
          label: option?.label ?? id,
          enabled: true,
          tags: ["tool-use"],
        },
      ],
    });
  };

  const toggleTag = (model: SuperModelOption, tag: SuperModelTag) => {
    const tags = model.tags.includes(tag)
      ? model.tags.filter((item) => item !== tag)
      : [...model.tags, tag];
    updateModel(model.id, { tags });
  };

  const routeRows: Array<{
    id: string;
    label: string;
    value: string;
    emptyLabel: string;
    onChange: (value: string) => void;
  }> = [
    {
      id: "super-default-model",
      label: "默认模型",
      value: draft.defaultModel,
      emptyLabel: "跟随主会话",
      onChange: (defaultModel) => patchDraft({ defaultModel }),
    },
    ...SUPER_TASK_TYPES.map((taskType) => {
      const route = draft.routes.find((item) => item.taskTypes.includes(taskType));
      return {
        id: `super-route-${taskType}`,
        label: TASK_LABEL[taskType],
        value: route?.model ?? "",
        emptyLabel: "自动",
        onChange: (model: string) => {
          const routes = draft.routes.filter(
            (item) => !item.taskTypes.includes(taskType),
          );
          patchDraft({
            routes: model ? [...routes, { taskTypes: [taskType], model }] : routes,
          });
        },
      };
    }),
  ];

  return (
    <div className="settings-page__sections">
      {error ? (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      ) : null}
      <SettingsCard
        title="模型池"
        description="池决定谁能上场；未指定模型的子代理默认从池中取用，池为空时跟随主会话。标签用于按任务类型路由。"
        icon={Layers}
        trailing={
          addable.length > 0 ? (
            <select
              aria-label="添加模型"
              value=""
              onChange={(event) => addModel(event.target.value)}
              className="h-6 w-40 rounded-md border border-border/70 bg-card px-1.5 text-[11px] text-foreground"
            >
              <option value="">＋ 添加模型</option>
              {addable.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.label}
                </option>
              ))}
            </select>
          ) : null
        }
      >
        {draft.models.length === 0 ? (
          <p className="settings-note">未配置模型池：子代理跟随主会话模型。</p>
        ) : (
          <ul className="settings-list">
            {draft.models.map((model) => (
              <li key={model.id} className="settings-item">
                <div className="flex items-center gap-2.5 px-3 py-2">
                  <Switch
                    size="sm"
                    checked={model.enabled}
                    aria-label={`${model.enabled ? "停用" : "启用"} ${model.label}`}
                    onChange={() => updateModel(model.id, { enabled: !model.enabled })}
                  />
                  <div className="min-w-0 flex-1">
                    <div className="flex min-w-0 items-baseline gap-2">
                      <span
                        className={`truncate text-[13px] font-medium ${model.enabled ? "text-foreground" : "text-muted-foreground"}`}
                      >
                        {model.label}
                      </span>
                      <span className="hidden truncate font-mono text-[10px] text-muted-foreground/80 sm:inline">
                        {model.id}
                      </span>
                    </div>
                    <div className="mt-1 flex flex-wrap items-center gap-1">
                      {SUPER_MODEL_TAGS.map((tag) => {
                        const active = model.tags.includes(tag);
                        return (
                          <button
                            key={tag}
                            type="button"
                            aria-pressed={active}
                            onClick={() => toggleTag(model, tag)}
                            className={`rounded-full border px-2 py-px text-[10px] leading-4 transition-colors ${
                              active
                                ? "border-primary/30 bg-primary/10 text-primary"
                                : "border-transparent text-muted-foreground hover:bg-muted"
                            }`}
                          >
                            {TAG_LABEL[tag]}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                  <Button
                    variant="ghost"
                    size="xs"
                    iconOnly
                    aria-label={`移除 ${model.label}`}
                    onClick={() =>
                      patchDraft({
                        models: draft.models.filter((item) => item.id !== model.id),
                      })
                    }
                  >
                    <X size={13} aria-hidden="true" />
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </SettingsCard>

      <SettingsCard
        title="路由"
        description="按任务类型把节点派给池内模型；未指定时用默认模型，默认留空则跟随主会话。"
        icon={Route}
      >
        <div className="grid gap-x-3 gap-y-2.5 p-3 sm:grid-cols-2 lg:grid-cols-3">
          {routeRows.map((row) => (
            <div key={row.id} className="min-w-0">
              <label
                htmlFor={row.id}
                className="mb-1 block text-[11px] text-muted-foreground"
              >
                {row.label}
              </label>
              <select
                id={row.id}
                value={row.value}
                onChange={(event) => row.onChange(event.target.value)}
                className={FIELD_CLASS}
              >
                <option value="">{row.emptyLabel}</option>
                {enabled.map((model) => (
                  <option key={model.id} value={model.id}>
                    {model.label}
                  </option>
                ))}
              </select>
            </div>
          ))}
        </div>
      </SettingsCard>

      <SettingsCard
        title="节点预算"
        description="节点上限含 1 个终验槽。"
        icon={Gauge}
      >
        <div className="grid gap-x-3 gap-y-2.5 p-3 sm:grid-cols-2">
          <label className="block">
            <span className="mb-1 block text-[11px] text-muted-foreground">节点上限</span>
            <input
              type="number"
              min={SUPER_MIN_MAX_NODES}
              value={nodeText}
              onChange={(event) => {
                const text = event.target.value;
                setNodeText(text);
                const parsed = parseWholeInput(text);
                if (parsed !== null && parsed >= SUPER_MIN_MAX_NODES)
                  patchDraft({ maxNodes: parsed });
              }}
              onBlur={commitNodeBudget}
              className={`${FIELD_CLASS} w-20`}
            />
          </label>
          <label className="block">
            <span className="mb-1 block text-[11px] text-muted-foreground">并发</span>
            <input
              type="number"
              min={SUPER_MIN_CONCURRENT}
              value={concurrencyText}
              onChange={(event) => {
                const text = event.target.value;
                setConcurrencyText(text);
                const parsed = parseWholeInput(text);
                if (parsed !== null && parsed >= SUPER_MIN_CONCURRENT)
                  patchDraft({ maxConcurrent: parsed });
              }}
              onBlur={commitConcurrency}
              className={`${FIELD_CLASS} w-20`}
            />
          </label>
        </div>
      </SettingsCard>
    </div>
  );
}

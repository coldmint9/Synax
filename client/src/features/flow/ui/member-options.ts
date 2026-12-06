





import { useCallback, useMemo } from "react";
import { extensionsApi } from "../../../adapters/transport/extensions";
import { skillsApi } from "../../../adapters/transport/skills";
import { subagentsApi } from "../../../adapters/transport/subagents";
import { buildAgentModelOptions } from "../../agent-workspace/composer/modelSelection";
import { SYNAX_PROFILE_ID } from "../../agent-workspace/composer/composerTypes";
import { modelOptionLabel } from "../../settings/lib/providerPresets";
import { useConfig } from "../../settings/useConfig";
import { useStaleResource } from "../../../shared/lib/staleResource";
import { useFlowStore } from "../data/flow-store";
import { FLOW_MEMBER_HUES, distinctTemplates, isDefaultMemberRole, memberTemplate, subagentTemplate, type FlowMemberTemplate } from "./member-templates";

export interface FlowChoice {
  value: string;
  label: string;
}

export const FLOW_REASONING_EFFORTS = ["low", "medium", "high", "xhigh"] as const;

export interface FlowMemberOptions {
  models: FlowChoice[];
  skills: FlowChoice[];
  mcpServers: FlowChoice[];
  templates: FlowMemberTemplate[];
  
  roles: string[];
}


const EMPTY_CHOICES: FlowChoice[] = [];
const EMPTY_TEMPLATES: FlowMemberTemplate[] = [];

export function useFlowMemberOptions(projectId: string | null): FlowMemberOptions {
  const { globalConfig, providers } = useConfig();
  const directory = useFlowStore((s) => s.directory);
  
  
  const skillsResource = useStaleResource<FlowChoice[]>(
    `flow:member-options:skills:${projectId ?? ""}`,
    useCallback(
      () =>
        skillsApi.list({ ...(projectId ? { projectId } : {}), profileId: SYNAX_PROFILE_ID }).then((result) =>
          result.items
            .filter((s) => s.status === "available" && Boolean(s.installPath))
            .map((s) => ({ value: s.id, label: s.label || s.name })),
        ),
      [projectId],
    ),
  );
  const mcpResource = useStaleResource<FlowChoice[]>(
    `flow:member-options:mcp:${projectId ?? ""}`,
    useCallback(
      () =>
        projectId
          ? extensionsApi.list(projectId, { view: "installed", kind: "mcp" }).then((result) =>
              result.items
                .filter((item) => item.installed && item.enabled)
                .map((item) => ({ value: item.id, label: item.name || item.id })),
            )
          : Promise.resolve(EMPTY_CHOICES),
      [projectId],
    ),
    Boolean(projectId),
  );
  const subagentsResource = useStaleResource<FlowMemberTemplate[]>(
    `flow:member-options:subagents:${projectId ?? ""}`,
    useCallback(
      () =>
        subagentsApi.list().then(({ items }) =>
          items.map((item, i) => subagentTemplate(item, FLOW_MEMBER_HUES[i % FLOW_MEMBER_HUES.length]!)),
        ),
      [],
    ),
  );
  const skills = skillsResource.data ?? EMPTY_CHOICES;
  const mcpServers = mcpResource.data ?? EMPTY_CHOICES;
  const subagents = subagentsResource.data ?? EMPTY_TEMPLATES;

  const models = useMemo(() => {
    const seen = new Map<string, string>();
    for (const model of buildAgentModelOptions(globalConfig, providers).apiModels) {
      const ref = `${model.providerId}/${model.modelId}`;
      if (!seen.has(ref)) seen.set(ref, modelOptionLabel(providers, model.providerId, model.label));
    }
    return [...seen].map(([value, label]) => ({ value, label }));
  }, [globalConfig, providers]);

  const templates = useMemo(
    () => distinctTemplates([...subagents, ...(directory ?? []).map(memberTemplate)]),
    [subagents, directory],
  );
  const roles = useMemo(
    () => [...new Set((directory ?? []).map((e) => e.member.role.trim()).filter((role) => !isDefaultMemberRole(role)))],
    [directory],
  );

  return { models, skills, mcpServers, templates, roles };
}

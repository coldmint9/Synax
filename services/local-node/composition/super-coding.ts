import {
  synaxModePromptRegistry,
  SynaxModePromptStrategy,
  type SynaxModePromptContext,
} from "../modules/agent-runtime/synax/synax-mode-prompt.js";
import { toolRegistry } from "../modules/agent-runtime/tool-registry.js";
import {
  workspaceFromMetadata,
  type SuperMetadataView,
} from "../../../packages/contracts/super-coding.js";
import {
  buildBackgroundSuperSection,
  buildSuperGraphSection,
  buildSuperModeSection,
  createSuperRuntimeDeps,
  createSuperService,
  createSuperTools,
  type SuperService,
} from "../modules/super-coding/index.js";








class SuperModePromptStrategy extends SynaxModePromptStrategy {
  readonly mode = "super" as const;

  




  private isPlanner(context: SynaxModePromptContext): boolean {
    const metadata = context.metadata as unknown as {
      superGraph?: Parameters<typeof buildSuperGraphSection>[0];
      subagentProfile?: unknown;
    };
    return metadata.subagentProfile === undefined;
  }

  buildSection(context: SynaxModePromptContext): string | null {
    return this.isPlanner(context) ? buildSuperModeSection() : null;
  }

  buildRuntimeState(context: SynaxModePromptContext): string | null {
    if (!this.isPlanner(context)) return null;
    const metadata = context.metadata as unknown as SuperMetadataView;
    const workspace = workspaceFromMetadata("", metadata, "");
    const graph = metadata.superGraph ?? undefined;
    return buildSuperGraphSection(graph, workspace.runs);
  }

  buildBackgroundState(context: SynaxModePromptContext): string | null {
    if ((context.mode !== "chat" && context.mode !== "goal") || !this.isPlanner(context)) return null;
    return buildBackgroundSuperSection(context.metadata as SuperMetadataView);
  }
}

let service: SuperService | null = null;
let registered = false;

export function getSuperCodingService(): SuperService {
  if (!service) {
    const deps = createSuperRuntimeDeps({
      onChildSettled: async (input) => {
        await service?.onChildSettled(input);
      },
    });
    service = createSuperService(deps);
  }
  return service;
}


export function registerSuperCoding(): void {
  if (registered) return;
  registered = true;
  for (const tool of createSuperTools(getSuperCodingService()))
    toolRegistry.register(tool);
  synaxModePromptRegistry.register(new SuperModePromptStrategy());
}

registerSuperCoding();

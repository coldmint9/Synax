import type { SuperCodingConfig } from "../../../../../packages/contracts/super-coding.js";
import type { ProviderDef } from "./config-types.js";















export function pruneSuperCodingConfig(
  config: SuperCodingConfig,
  providers: readonly ProviderDef[],
): SuperCodingConfig {
  const modelsByProvider = new Map<string, ReadonlySet<string> | null>();
  for (const provider of providers) {
    if (provider.kind !== "api") continue;
    modelsByProvider.set(
      provider.id,
      provider.models.length
        ? new Set(provider.models.map((model) => model.id))
        : null,
    );
  }
  const routable = (ref: string): boolean => {
    const value = ref.trim();
    const slash = value.indexOf("/");
    if (slash <= 0 || slash === value.length - 1) return false;
    const models = modelsByProvider.get(value.slice(0, slash));
    if (models === undefined) return false;
    return models === null || models.has(value.slice(slash + 1));
  };

  const models = config.models.filter((model) => routable(model.id));
  const routes = config.routes.filter((route) => routable(route.model));
  const defaultModel = routable(config.defaultModel) ? config.defaultModel : "";
  if (
    models.length === config.models.length &&
    routes.length === config.routes.length &&
    defaultModel === config.defaultModel
  )
    return config;
  return { ...config, models, routes, defaultModel };
}

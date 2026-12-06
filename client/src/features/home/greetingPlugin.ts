import type { ReactNode } from "react";
import type { Locale } from "../../shared/lib/i18n";
import type { GreetingPhase } from "./greetingPhase";





export interface GreetingPluginContext {
  locale: Locale;
  phase: GreetingPhase;
  
  now: Date;
}







export interface GreetingPlugin {
  id: string;
  
  order?: number;
  
  available?: (context: GreetingPluginContext) => boolean;
  render: (context: GreetingPluginContext) => ReactNode;
}


export const GREETING_PLUGINS: readonly GreetingPlugin[] = [];

export function activeGreetingPlugins(
  plugins: readonly GreetingPlugin[],
  context: GreetingPluginContext,
): GreetingPlugin[] {
  return plugins
    .filter((plugin) => (plugin.available ? plugin.available(context) : true))
    .sort((left, right) => (left.order ?? 0) - (right.order ?? 0));
}

import { createGlassScheduler, type GlassScheduler } from "./scheduler";
import type { createGlassRenderer } from "./renderer";

export interface GlassRuntime {
  scheduler: GlassScheduler;
  loadRenderer(): Promise<{ createGlassRenderer: typeof createGlassRenderer }>;
}

const runtime: GlassRuntime = {
  scheduler: createGlassScheduler(),
  
  loadRenderer: () => import("./renderer"),
};


export function getGlassRuntime(): GlassRuntime { return runtime; }

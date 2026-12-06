import { z } from "zod/v4";
import type { AgentRunStreamChunk, StreamTurnRequest } from "../contracts.js";
import type { AgentSessionStreamMode } from "../../../infrastructure/runtime/ipc/agent-session-protocol.js";
import type { SessionStopScope } from "../side-chat-contract.js";

const workspaceLocationSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("host"), path: z.string() }),
  z.object({
    kind: z.literal("wsl"),
    distribution: z.string(),
    path: z.string(),
  }),
]);

export const backendIdSchema = z.literal("native");
export type BackendId = z.infer<typeof backendIdSchema>;
export const backendBindingSchema = z.object({
  version: z.literal(1),
  
  id: z.string().min(1),
  model: z.string().nullable(),
  workDir: z.string().nullable(),
  workspaceLocation: workspaceLocationSchema.optional(),
  
  rootWorktrees: z.record(z.string(), workspaceLocationSchema).optional(),
  
  userWorktrees: z.record(z.string(), workspaceLocationSchema).optional(),
  
  executionRootId: z.string().optional(),
  workspaceBindingRevision: z.number().int().nonnegative().optional(),
  workspaceRoots: z
    .array(
      z.object({
        id: z.string(),
        name: z.string(),
        path: z.string(),
        status: z.enum(["available", "missing"]),
        location: workspaceLocationSchema.optional(),
      }),
    )
    .optional(),
});
export type BackendBinding = z.infer<typeof backendBindingSchema>;
export type CapabilitySupport = "supported" | "unsupported" | "unverified";
export interface BackendCapabilities {
  
  nativeControls: CapabilitySupport;
  resume: CapabilitySupport;
  permissions: CapabilitySupport;
  interactions: CapabilitySupport;
  cancel: CapabilitySupport;
  chat: CapabilitySupport;
  plan: CapabilitySupport;
  goal: CapabilitySupport;
  nativeSessionResume: CapabilitySupport;
  jsonlEvents: CapabilitySupport;
}
export interface BackendDescription {
  id: BackendId;
  label: string;
  kind: "native";
  experimental?: boolean;
  capabilities: BackendCapabilities;
}
export interface BackendAdapter {
  stream(
    sessionId: string,
    mode: AgentSessionStreamMode,
    input: StreamTurnRequest,
    signal?: AbortSignal,
  ): AsyncGenerator<AgentRunStreamChunk>;
  
  interrupt(
    sessionId: string,
    reason: string,
    scope?: SessionStopScope,
  ): Promise<void>;
  close(sessionId: string): Promise<void>;
}
export const BACKENDS: readonly BackendDescription[] = [
  {
    id: "native",
    label: "Synax",
    kind: "native",
    capabilities: {
      nativeControls: "supported",
      resume: "supported",
      permissions: "supported",
      interactions: "supported",
      cancel: "supported",
      chat: "supported",
      plan: "supported",
      goal: "supported",
      nativeSessionResume: "supported",
      jsonlEvents: "supported",
    },
  },
];

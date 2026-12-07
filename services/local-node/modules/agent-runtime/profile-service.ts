import { browserToolId } from "../../../mcp/browser/browser-manifest.js";
import {
  specialistBaseProfile,
  resolveSpecialistProfile,
} from "./specialist-profile.js";
import { subagentBaseProfile, resolveSubagentProfile } from "./subagent-profile.js";
import {
  CONVERSATION_MERGE_WORKER_PROFILE_ID,
  conversationMergeWorkerProfile,
} from "./conversation-git/worker-profile.js";
import type {
  AgentProfile,
  AgentProfileKind,
  AgentSession,
} from "./contracts.js";
import { AgentNotFoundError, AgentValidationError } from "./runtime-errors.js";

const allowRead = (
  reason = "Project-contained read is allowed.",
): { gate: "read"; pattern: string; action: "allow"; reason: string } => ({
  gate: "read",
  pattern: "*",
  action: "allow",
  reason,
});

const denyWrite = (
  reason: string,
): { gate: "write"; pattern: string; action: "deny"; reason: string } => ({
  gate: "write",
  pattern: "*",
  action: "deny",
  reason,
});

export const BUILTIN_AGENT_PROFILES: AgentProfile[] = [
  subagentBaseProfile,
  specialistBaseProfile,
  conversationMergeWorkerProfile,
  {
    id: "planner",
    label: "Planner",
    kind: "planner",
    mode: "primary",
    description: "Turn project intent into Synax goals and actions.",
    defaultThinkingMode: "standard",
    allowedCapabilities: [
      "media.read",
      "subagent.delegate",
      "subagent.lifecycle",
      "task.create",
      "task.update",
      "task.get",
      "task.list",
      "skill.load",
      "session.list",
      "session.status",
      "session.read",
      "session.search",
    ],
    permissionDefaults: [
      allowRead(),
      {
        gate: "write",
        pattern: "*",
        action: "ask",
        reason: "Planning changes require approval.",
      },
    ],
    maxSteps: 12,
    status: "active",
    toolPolicy: {
      allowParallelReadTools: true,
      allowSubtasks: true,
      maxParallelReadTools: 4,
    },
    loopHints: ["Prefer task decomposition and clear next actions."],
  },
  {
    id: "executor",
    label: "Executor",
    kind: "executor",
    mode: "primary",
    description:
      "Read, edit, and coordinate bounded implementation work inside Synax.",
    defaultThinkingMode: "standard",
    allowedCapabilities: [
      "bash",
      "run",
      "python.run",
      "file.read",
      "media.read",
      "media.generate",
      "media.speak",
      "media.transcribe",
      "media.video",
      "rg",
      "file.list",
      "file.glob",
      "webSearch",
      "diff.read",
      "file.write",
      "file.generate",
      "file.edit",
      "file.multi_edit",
      "file.delete",
      "task.create",
      "task.update",
      "task.get",
      "task.list",
      "subagent.delegate",
      "subagent.lifecycle",
      "skill.load",
      "session.list",
      "session.status",
      "session.read",
      "session.search",
      browserToolId("navigate"),
      browserToolId("snapshot"),
      browserToolId("click"),
      browserToolId("type"),
      browserToolId("screenshot"),
      browserToolId("console"),
      browserToolId("network"),
      browserToolId("evaluate"),
      browserToolId("wait"),
      browserToolId("close"),
    ],
    permissionDefaults: [
      allowRead(),
      {
        gate: "write",
        pattern: "*",
        action: "ask",
        reason: "Writes require approval.",
      },
    ],
    maxSteps: 16,
    status: "active",
    toolPolicy: {
      allowParallelReadTools: true,
      allowSubtasks: true,
      maxParallelReadTools: 4,
    },
    loopHints: [
      "Use read tools to build context before any write.",
      "For multi-step work, track steps with task.create and task.update.",
    ],
  },
  {
    id: "reviewer",
    label: "Reviewer",
    kind: "reviewer",
    mode: "subagent",
    description: "Review completed action evidence against a goal.",
    defaultThinkingMode: "deep",
    allowedCapabilities: [
      "media.read",
      "bash",
      "rg",
      "webSearch",
      "diff.read",
      "skill.load",
      "session.list",
      "session.status",
      "session.read",
      "session.search",
      browserToolId("navigate"),
      browserToolId("snapshot"),
      browserToolId("screenshot"),
      browserToolId("console"),
      browserToolId("network"),
      browserToolId("wait"),
    ],
    permissionDefaults: [
      allowRead(),
      denyWrite("Reviewer is read-only in v1."),
    ],
    maxSteps: 14,
    status: "active",
    toolPolicy: {
      allowParallelReadTools: true,
      allowSubtasks: false,
      maxParallelReadTools: 4,
    },
    loopHints: ["Focus on risks, regressions, and missing evidence."],
    allowsSubsessions: true,
  },
  {
    id: "explorer",
    label: "Explorer",
    kind: "explorer",
    mode: "subagent",
    description:
      "Fast bounded codebase investigation for another agent or user.",
    defaultThinkingMode: "fast",
    allowedCapabilities: [
      "media.read",
      "bash",
      browserToolId("navigate"),
      browserToolId("snapshot"),
      browserToolId("screenshot"),
      "rg",
      "file.list",
      "file.glob",
      "webSearch",
      "diff.read",
      "skill.load",
      "session.list",
      "session.status",
      "session.read",
      "session.search",
    ],
    permissionDefaults: [
      allowRead(),
      denyWrite("Explorer is read-only in v1."),
      {
        gate: "task",
        pattern: "*",
        action: "deny",
        reason: "Explorer cannot delegate more tasks in v1.",
      },
    ],
    maxSteps: 8,
    status: "active",
    toolPolicy: {
      allowParallelReadTools: true,
      allowSubtasks: false,
      maxParallelReadTools: 4,
    },
    loopHints: [
      "Use file.read, rg and bash to gather direct code evidence.",
      "Summarize concrete evidence with cited file paths.",
    ],
    allowsSubsessions: true,
  },
];

export class ProfileService {
  private readonly profiles = new Map(
    BUILTIN_AGENT_PROFILES.map((profile) => [profile.id, profile]),
  );

  getForSession(session: AgentSession): AgentProfile {
    return resolveSubagentProfile(resolveSpecialistProfile(this.get(session.profileId), session), session);
  }

  list(): AgentProfile[] {
    return [...this.profiles.values()].filter(
      (profile) => profile.status === "active" && !["specialist", "explorer", "reviewer", "git-merge-worker"].includes(profile.id),
    );
  }

  get(profileId: string): AgentProfile {
    const profile = this.profiles.get(profileId);
    if (!profile) throw new AgentNotFoundError(profileId);
    return profile;
  }

  maybeGet(profileId: string): AgentProfile | undefined {
    return this.profiles.get(profileId);
  }

  tryGet(profileId: string): AgentProfile {
    const profile = this.profiles.get(profileId);
    if (!profile) return this.profiles.get("executor")!;
    return profile;
  }

  assertCanStart(
    profileId: string,
    input: { parentSessionId?: string | null } = {},
  ): AgentProfile {
    const profile = this.get(profileId);
    if (profile.id === CONVERSATION_MERGE_WORKER_PROFILE_ID && !input.parentSessionId)
      throw new AgentValidationError(
        "Git merge worker sessions require a parent and a bound merge task.",
      );
    if (["specialist", "subagent"].includes(profile.id) && !input.parentSessionId)
      throw new AgentValidationError(
        "Specialist sessions require a parent and a task snapshot.",
      );
    if (profile.status !== "active")
      throw new AgentValidationError(`Agent profile ${profileId} is disabled.`);
    if (input.parentSessionId && profile.mode !== "subagent") {
      throw new AgentValidationError(
        "Child sessions must use a subagent profile.",
      );
    }
    return profile;
  }

  register(profile: AgentProfile): void {
    this.profiles.set(profile.id, profile);
  }

  isReadOnlyProfile(kind: AgentProfileKind): boolean {
    return kind === "reviewer" || kind === "explorer";
  }
}

export const profileService = new ProfileService();

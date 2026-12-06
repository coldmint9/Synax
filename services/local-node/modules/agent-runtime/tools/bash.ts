import { lstat } from "node:fs/promises";
import {
  runCommand,
  runShellCommand,
  runBackgroundShellCommand,
} from "./exec-async.js";
import * as z from "zod/v4";
import type {
  DeliveryEffect,
  RegisteredTool,
  ToolExecutionResult,
  ToolExecutionInput,
} from "../contracts.js";
import { reviewShellText } from "../command-review.js";
import { recordBashFileReads } from "../read-tracker.js";
import { isUnrestrictedSession, hasToolApproval } from "../sandbox/index.js";
import { PATH_EXTRACTORS } from "../sandbox/path-extractors.js";
import { DATA_ROOT } from "../../../infrastructure/runtime/env.js";
import {
  inspectWorkspaceProcessWrite,
  isInsideProcessScratch,
  processArtifactWriteMessage,
  sessionProcessScratchDir,
} from "../process-scratch.js";
import { logger } from "../../../infrastructure/runtime/logger.js";
import {
  bashPermissionSummary,
  parseBashInvocations,
  hasBackgroundBashOperator,
} from "./bash-command-policy.js";
import { resolveWorkspacePath, sessionWorkspaceDirectories, workspaceRoot } from "./workspace.js";
import { parseWslUncPath } from "../../workspace-location.js";
import {
  sessionCacheRoot,
  sessionCommandEnvironment,
  sessionHomeDir,
} from "./session-home.js";
import {
  DEPENDENCY_ASSESSMENT_MS,
  EXEC_TIMEOUT_MS,
  EXEC_TIMEOUT_WINDOW_TEXT,
  MAX_EXEC_TIMEOUT_MS,
  resolveExecTimeoutMs,
} from "./command-timeout.js";
export { resolveExecTimeoutMs } from "./command-timeout.js";

const SAFE_REDIRECT_TARGETS = new Set([
  "/dev/null",
  "/dev/stdout",
  "/dev/stderr",
]);
const MAX_OUTPUT_BYTES = 64_000;

export const MAX_BASH_COMMAND_CHARS = 8_000;


function truncateCapture(
  text: string,
  truncatedFlag: boolean,
  totalBytes: number,
  label: "STDOUT" | "STDERR",
): { text: string; truncated: boolean } {
  const truncated = truncatedFlag || text.length > MAX_OUTPUT_BYTES;
  if (!truncated) return { text, truncated: false };
  return {
    text:
      text.substring(0, MAX_OUTPUT_BYTES) +
      `\n\n[${label} TRUNCATED: ${Math.max(totalBytes, text.length)} bytes total, showing first ${MAX_OUTPUT_BYTES}.]`,
    truncated: true,
  };
}






function checkFileRedirects(command: string): string | null {
  let inSingle = false;
  let inDouble = false;

  for (let i = 0; i < command.length; i++) {
    const ch = command[i];

    if (ch === "'" && !inDouble) {
      inSingle = !inSingle;
      continue;
    }
    if (ch === '"' && !inSingle) {
      inDouble = !inDouble;
      continue;
    }
    if (inSingle || inDouble) continue;

    
    if (
      ch === ">" ||
      (ch === "2" && i + 1 < command.length && command[i + 1] === ">")
    ) {
      const redirectPos = ch === "2" ? i + 1 : i;
      let j = redirectPos;
      while (j < command.length && command[j] === ">") {
        j++;
      }
      
      while (j < command.length && /\s/.test(command[j])) j++;
      
      let target = "";
      while (
        j < command.length &&
        !/\s/.test(command[j]) &&
        command[j] !== "|" &&
        command[j] !== ";" &&
        command[j] !== "&"
      ) {
        target += command[j];
        j++;
      }
      if (target && !SAFE_REDIRECT_TARGETS.has(target)) {
        return `File redirection to '${target}' is not allowed. Bash is a read-only tool. Redirect only to /dev/null, /dev/stdout, or /dev/stderr.`;
      }
      i = j - 1;
    }
  }

  return null;
}






function detectCommandNotFound(
  stderr: string,
  command: string,
): { notFound: boolean; commandName: string } {
  const patterns = [
    /command not found/i,
    /not found/i,
    /No such file/i,
    /not recognized/i,
  ];

  for (const pattern of patterns) {
    const match = stderr.match(pattern);
    if (match) {
      
      const cmdMatch = stderr.match(/(?:'|")([^'"]+)(?:'|")/);
      const firstInvocation = parseBashInvocations(command)[0];
      const cmdName = cmdMatch?.[1] ?? firstInvocation?.command ?? "unknown";
      return { notFound: true, commandName: cmdName };
    }
  }

  return { notFound: false, commandName: "" };
}



function looksLikePath(token: string): boolean {
  if (!token || token.length === 0) return false;
  
  if (token.startsWith("-")) return false;
  
  if (/^\d+$/.test(token)) return false;
  
  if (token.includes("/")) return true;
  
  if (token.startsWith("./") || token.startsWith("..")) return true;
  
  if (token === ".") return true;
  
  if (/\.[a-zA-Z]{1,6}$/.test(token)) return true;
  return false;
}




export function extractBashPaths(command: string): string[] {
  const paths: string[] = [];

  
  const quotedRegex = /(["'])((?:(?!\1)[^\\]|\\.)*)\1/g;
  let qMatch;
  while ((qMatch = quotedRegex.exec(command)) !== null) {
    const content = qMatch[2];
    if (looksLikePath(content)) paths.push(content);
  }

  
  const withoutQuotes = command
    .replace(/"[^"]*"/g, " ")
    .replace(/'[^']*'/g, " ");
  const tokens = withoutQuotes.split(/\s+/);
  for (const token of tokens) {
    if (looksLikePath(token)) paths.push(token);
  }

  return paths;
}



const PROCESS_ARTIFACT_CLEANUP = new Set(["rm", "rmdir"]);


function blockedBashProcessArtifact(
  command: string,
  cwd: string,
  sessionId: string,
): string | null {
  const writes = parseBashInvocations(command).filter((item) => item.risk === "write");
  if (writes.length === 0) return null;
  if (writes.every((item) => PROCESS_ARTIFACT_CLEANUP.has(item.command))) return null;
  const scratchDir = sessionProcessScratchDir(DATA_ROOT, sessionId);
  const roots = sessionWorkspaceDirectories(sessionId);
  for (const candidate of PATH_EXTRACTORS.bash({ command, workdir: cwd }, workspaceRoot(sessionId))) {
    if (isInsideProcessScratch(candidate, scratchDir)) continue;
    const inspection = inspectWorkspaceProcessWrite(candidate, roots);
    if (inspection.blocked) return processArtifactWriteMessage(inspection, scratchDir);
  }
  return null;
}

function processArtifactBlockResult(command: string, commandPreview: string, message: string) {
  return {
    result: {
      command,
      exitCode: null,
      stdout: "",
      stderr: message,
      stdoutTruncated: false,
      stderrTruncated: false,
    },
    displaySummary: `bash blocked process artifact: ${commandPreview}`,
    artifacts: [
      {
        kind: "evidence" as const,
        title: "Bash blocked",
        summary: message,
        risk: "medium" as const,
      },
    ],
  };
}

export const bashTool: RegisteredTool = {
  id: "bash",
  
  supportsParallel: false,
  label: "Bash",
  description:
    "Executes a bash command in the workspace. Use file.edit or file.generate for product-code changes that need line attribution. Set async:true to return a commandTaskId before setup/resource waiting and continue independent work; completion is automatically queued into the next step. Use command.manage status, wait or cancel to control the task. Prefer async:true for independent work in this turn. In a primary conversation, background:true automatically waits for completion across turns. Use watch:false for a service meant to stay running. Foreground and async commands run non-interactively with CI=1, so test runners such as Vitest use one-shot mode instead of watch mode. Permission is enforced per command and subcommand (e.g. git:diff vs git:push). File redirections are blocked except to /dev/null, /dev/stdout, and /dev/stderr unless the session is unrestricted. Intermediate acceptance, visual-check, verification screenshots and other throwaway process files must go under $SYNAX_PROCESS_SCRATCH (processScratch in the runtime environment), never into the workspace. Prefer dedicated tools (file.read, rg, file.list) when possible. Use installed project executables or package scripts; avoid nested npx wrappers.",
  category: "shell",
  internalGate: "shell",
  mutability: "read",
  resumeBehavior: "auto",
  inputSchema: z.object({
    command: z
      .string()
      .min(1)
      .max(MAX_BASH_COMMAND_CHARS)
      .describe("The shell command to execute; no NUL bytes. Runs in the execution host shell reported by the runtime environment. For tests and builds, keep live output (or tee to a log); piping into tail hides progress until exit. Run the smallest relevant tests first; rerun only after changes or to investigate a specific failure, and run a broad suite once for final verification. Reuse pending commandTaskId results instead of launching duplicate builds/tests. Prefer rg/file.read for inspection during builds. Split large suites or use runner shards to fit the command deadline."),
    workdir: z
      .string()
      .optional()
      .describe(
        "Existing directory relative to cwd (the default), or an absolute path in any workspace directory. External directories may require approval.",
      ),
    verification: z.boolean().optional().describe(
      "Set true for a check of the requested behavior, such as a test or build. The completed command's exit code becomes delivery evidence.",
    ),
    stdin: z
      .string()
      .optional()
      .describe("Optional text to pipe into the command via stdin."),
    background: z
      .boolean()
      .optional()
      .describe(
        "Start a background process and return its process ID. The primary conversation follows its exit by default. Cannot combine with async:true.",
      ),
    watch: z
      .boolean()
      .optional()
      .describe("With background:true, defaults to true. Set false for a service that should keep running while the conversation continues."),
    async: z.boolean().optional().describe(
      `Return a commandTaskId before setup and resource admission, then execute asynchronously using the shared completion queue. Default false waits for the command, with dependency assessment at ${DEPENDENCY_ASSESSMENT_MS / 1000}s. timeoutMs still applies. Use command.manage status for nonblocking progress, wait before dependent work, or cancel to stop. Cannot combine with background:true or shell background operators (&).`,
    ),
    timeoutMs: z
      .number()
      .int()
      .optional()
      .describe(
        `Wall-clock limit for this command in ms (${EXEC_TIMEOUT_WINDOW_TEXT}); a value outside that window is clamped to the nearest bound instead of being rejected. Choose a shorter deadline for quick searches and reads. At ${DEPENDENCY_ASSESSMENT_MS / 1000}s the runtime requests a dependency assessment without killing the process. On hard timeout partial output is returned with a [TIMED OUT] marker and elapsed time; inspect it and adjust the scope or timeout before retrying. Ignored when background is true.`,
      ),
  }).superRefine((args, ctx) => {
    if (args.async && (args.background || hasBackgroundBashOperator(args.command)))
      ctx.addIssue({ code: "custom", path: ["async"], message: "async:true cannot be combined with background:true or shell background operators (&)." });
  }),
  progressiveDetails:
    `Accepts { command: string, workdir?: string, stdin?: string, async?: boolean, background?: boolean, watch?: boolean, timeoutMs?: number }. async:true runs a finite command without blocking the next step and returns commandTaskId; the same command.manage completion queue used by ${DEPENDENCY_ASSESSMENT_MS / 1000}s monitoring delivers its result automatically. async:false (default) waits normally, with a dependency assessment at ${DEPENDENCY_ASSESSMENT_MS / 1000}s. Use command.manage wait before dependent work and final aggregation, or cancel to stop. Foreground and async commands set CI=1 and honor timeoutMs (${EXEC_TIMEOUT_WINDOW_TEXT}); a value outside that window is clamped to the nearest bound instead of rejected, so use async:true when the work genuinely needs longer. background:true starts a background task and follows its exit across turns by default in primary conversations. Set watch:false for a long-lived service. background:true cannot be combined with async:true; shell background operators (&) are also incompatible with async:true. After a timeout inspect partial output and change the approach before retrying. Do not detach with nohup or disown. Commands are classified as read-only or mutating for permission checks (e.g. rg, git:diff vs npm, git:push). Pipes and chains evaluate every segment. If a command is unavailable, fall back to dedicated tools.`,
  getPattern(args) {
    if (
      typeof args === "object" &&
      args &&
      "command" in args &&
      typeof (args as { command?: unknown }).command === "string"
    ) {
      return bashPermissionSummary((args as { command: string }).command);
    }
    return undefined;
  },
  execute(input) {
    return executeBash(input);
  },
};

interface BashBackgroundCommand {
  sessionId: string;
  command: string;
  cwd: string;
  stdin?: string;
  watch?: boolean;
}

type StartBashBackground = (
  command: BashBackgroundCommand,
) => Promise<ToolExecutionResult>;

export function executeBash(
  input: ToolExecutionInput,
  timeoutMs?: number,
  startBackground?: StartBashBackground,
): ToolExecutionResult | Promise<ToolExecutionResult> {
  const args = input.args as {
    command?: string;
    
    actionTitle?: unknown;
    verification?: boolean;
    workdir?: string;
    stdin?: string;
    background?: boolean;
    watch?: boolean;
    async?: boolean;
    timeoutMs?: number;
  };
  if (!args?.command) throw new Error("command is required.");

  const command = args.command;
  if (args.async === true) {
    if (args.background || hasBackgroundBashOperator(command))
      throw new Error("async:true cannot be combined with background:true or shell background operators (&).");
    if (!input.runId || !input.onCommandStarted)
      throw new Error("async:true requires an active managed command execution.");
  }
  const commandPreview =
    command.length > 80 ? command.substring(0, 77) + "..." : command;

  
  if (command.includes("\0")) {
    throw new Error("Command contains null byte.");
  }

  
  if (
    !isUnrestrictedSession(input.sessionId) &&
    !hasToolApproval(input.sessionId, input.toolId)
  ) {
    const redirectError = checkFileRedirects(command);
    if (redirectError) {
      return {
        result: {
          command,
          exitCode: null,
          stdout: "",
          stderr: redirectError,
          stdoutTruncated: false,
          stderrTruncated: false,
        },
        displaySummary: `bash blocked: ${commandPreview}`,
        artifacts: [
          {
            kind: "evidence",
            title: "Bash blocked",
            summary: redirectError,
            risk: "medium",
          },
        ],
      };
    }
  }

  
  const root = workspaceRoot(input.sessionId);
  const cwd = args.workdir
    ? resolveWorkspacePath(args.workdir, input.sessionId)
    : root;
  const processArtifactError = blockedBashProcessArtifact(command, cwd, input.sessionId);
  if (processArtifactError) return processArtifactBlockResult(command, commandPreview, processArtifactError);

  
  const execTimeoutMs = resolveExecTimeoutMs(timeoutMs ?? args.timeoutMs);

  
  return executeBashCommand({
    toolCallId: input.toolCallId,
    onStarted: input.onCommandStarted,
    
    
    onProgress: input.onProgress,
    
    waitForCleanup: args.verification === true || input.toolId === "verification.run",
    verification: args.verification,
    sessionId: input.sessionId,
    command,
    commandPreview,
    cwd,
    stdin: args.stdin,
    watch: args.watch,
    timeoutMs: execTimeoutMs,
    background: args.background === true || hasBackgroundBashOperator(command),
    ...(typeof args.actionTitle === "string" && args.actionTitle.trim()
      ? { actionTitle: args.actionTitle.trim() }
      : {}),
  }, startBackground);
}

interface BashExecutionInput extends BashBackgroundCommand {
  toolCallId: string;
  onStarted?: () => void;
  
  onProgress?: (progress: { bytes?: number }) => void;
  waitForCleanup?: boolean;
  verification?: boolean;
  background?: boolean;
  timeoutMs: number;
  commandPreview: string;
  
  actionTitle?: string;
}

function commandWriteTargets(command: string, cwd: string, sessionId: string): string[] {
  const targets = new Set<string>();
  const scratch = sessionProcessScratchDir(DATA_ROOT, sessionId);
  reviewShellText(command, {
    cwd,
    checkPath(filename, write) {
      if (write && !isInsideProcessScratch(filename, scratch)) targets.add(filename);
      return { kind: "ok" };
    },
    shadowedExecutable: () => null,
  });
  return [...targets];
}

function writeTargetVersions(targets: readonly string[]): Promise<Array<string | null>> {
  return Promise.all(targets.map(async filename => {
    try {
      const stat = await lstat(filename, { bigint: true });
      return `${stat.ino}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}`;
    } catch (error) {
      
      return typeof error === "object" && error && "code" in error && error.code === "ENOENT" ? "missing" : null;
    }
  }));
}

async function executeBashCommand(
  input: BashExecutionInput,
  startBackground?: StartBashBackground,
): Promise<ToolExecutionResult> {
  const { command, commandPreview, cwd } = input;
  const stop = (stderr: string, title: string): ToolExecutionResult => ({
    result: {
      command,
      exitCode: null,
      stdout: "",
      stderr,
      stdoutTruncated: false,
      stderrTruncated: false,
    },
    displaySummary: `${title}: ${commandPreview}`,
    artifacts: [
      { kind: "evidence", title, summary: stderr || title, risk: "medium" },
    ],
  });

  
  const isWindowsHostShell =
    process.platform === "win32" && !parseWslUncPath(cwd);
  const inlineValidation = process.platform !== "win32" && !parseWslUncPath(cwd) && !input.background;
  if (!isWindowsHostShell && !inlineValidation) {
    const syntaxCheck = await runCommand("/bin/bash", ["-n", "-c", command], {
      cwd,
      maxBufferBytes: MAX_OUTPUT_BYTES,
      timeoutMs: 10_000,
    });
    if (syntaxCheck.timedOut) {
      return stop(
        "Syntax validation timed out.",
        "Bash syntax check timed out",
      );
    }
    if (syntaxCheck.status !== 0) {
      const stderr = (syntaxCheck.stderr || "").substring(0, MAX_OUTPUT_BYTES);
      return {
        result: {
          command,
          exitCode: null,
          stdout: "",
          stderr,
          stdoutTruncated: false,
          stderrTruncated: syntaxCheck.stderr.length > MAX_OUTPUT_BYTES,
        },
        displaySummary: `bash syntax error: ${commandPreview}`,
        artifacts: [
          {
            kind: "evidence",
            title: "Bash syntax error",
            summary: stderr || "Syntax validation failed.",
            risk: "medium",
          },
        ],
      };
    }
  }

  if (input.background) {
    if (startBackground) {
      const { sessionId, stdin, watch } = input;
      return startBackground({ sessionId, command, cwd, stdin, watch });
    }
    const process = await runBackgroundShellCommand(input.sessionId, command, {
      cwd,
      env: {
        ...sessionCommandEnvironment(
          await sessionHomeDir(DATA_ROOT, input.sessionId),
          globalThis.process.env,
          !parseWslUncPath(cwd),
          sessionCacheRoot(DATA_ROOT),
        ),
        SYNAX_PROCESS_SCRATCH: sessionProcessScratchDir(DATA_ROOT, input.sessionId),
      },
      stdin: input.stdin,
      waitForJobs: hasBackgroundBashOperator(command),
      ...(input.actionTitle ? { title: input.actionTitle } : {}),
    });
    return {
      result: { ...process, command, background: true },
      displaySummary: `Background service started: ${commandPreview}`,
      artifacts: [],
    };
  }

  
  const home = await sessionHomeDir(DATA_ROOT, input.sessionId);
  const writeTargets = commandWriteTargets(command, cwd, input.sessionId);
  const beforeWrite = await writeTargetVersions(writeTargets);
  const startedAtMs = Date.now();
  if (!inlineValidation) input.onStarted?.();
  
  
  const reportProgress = input.onProgress
    ? (() => {
        let lastAt = 0;
        let bytes = 0;
        return (chunk: string): void => {
          bytes += Buffer.byteLength(chunk);
          const now = Date.now();
          if (now - lastAt < 500) return;
          lastAt = now;
          input.onProgress?.({ bytes });
        };
      })()
    : undefined;
  const options = {
    cwd,
    onStdout: reportProgress,
    waitForCleanup: input.waitForCleanup,
    maxBufferBytes: MAX_OUTPUT_BYTES * 2,
    timeoutMs: input.timeoutMs,
    
    env: {
      ...sessionCommandEnvironment(
        home,
        process.env,
        !parseWslUncPath(cwd),
        sessionCacheRoot(DATA_ROOT),
      ),
      CI: "1",
      SYNAX_PROCESS_SCRATCH: sessionProcessScratchDir(DATA_ROOT, input.sessionId),
    },
    stdin: input.stdin ?? undefined,
    validateBash: inlineValidation,
    onStarted: inlineValidation ? input.onStarted : undefined,
  };
  
  const result = isWindowsHostShell
    ? await runShellCommand(command, options)
    : await runCommand("/bin/bash", ["-o", "pipefail", "-c", command], options);
  const elapsedMs = Date.now() - startedAtMs;
  const afterWrite = await writeTargetVersions(writeTargets);
  const changed = afterWrite.some((after, index) => after !== null && beforeWrite[index] !== null && after !== beforeWrite[index]);
  const deliveryEffect: DeliveryEffect | undefined = changed ? "changed"
    : input.verification ? (result.status === 0 && !result.error && !result.timedOut ? "checkPassed" : "checkFailed")
    : undefined;
  logger.info({ event: "command.completed", sessionId: input.sessionId, toolCallId: input.toolCallId,
    timings: result.timings, exitCode: result.status, timedOut: result.timedOut,
    syntaxError: result.syntaxError, setupTimedOut: result.setupTimedOut }, "Command execution timing");
  if (result.setupTimedOut) return stop("Syntax validation or process registration timed out.", "Bash setup timed out");
  if (result.syntaxError) return stop(result.stderr, "bash syntax error");

  
  if (result.error || result.timedOut) {
    if (result.timedOut) {
      const stdoutCapture = truncateCapture(
        result.stdout ?? "",
        result.stdoutTruncated,
        result.stdoutBytes,
        "STDOUT",
      );
      const stderrCapture = truncateCapture(
        result.stderr ?? "",
        result.stderrTruncated,
        result.stderrBytes,
        "STDERR",
      );
      const timeoutSeconds = input.timeoutMs / 1000;
      const elapsedSeconds = (elapsedMs / 1000).toFixed(1);
      const timeoutMarker = `[TIMED OUT after ${timeoutSeconds}s (elapsed ${elapsedSeconds}s): the command was killed, so its output is partial.]`;
      const retryAdvice = input.timeoutMs < MAX_EXEC_TIMEOUT_MS
        ? `If it legitimately needs more time, raise timeoutMs once with a larger timeoutMs (max ${MAX_EXEC_TIMEOUT_MS / 1000}s).`
        : "The maximum command timeout was reached; split or narrow the work before retrying.";
      const timeoutNotice = `Command timed out after ${timeoutSeconds}s (elapsed ${elapsedSeconds}s). Output captured before the kill is preserved above. Inspect the partial output and change the approach before retrying; do not blindly repeat the same command. ${retryAdvice}`;
      return {
        ...(deliveryEffect && { deliveryEffect }),
        result: {
          command,
          exitCode: null,
          stdout: stdoutCapture.text
            ? `${stdoutCapture.text}\n\n${timeoutMarker}`
            : timeoutMarker,
          stderr: stderrCapture.text
            ? `${stderrCapture.text}\n${timeoutNotice}`
            : timeoutNotice,
          stdoutTruncated: stdoutCapture.truncated,
          stderrTruncated: stderrCapture.truncated,
        },
        displaySummary: `bash timed out after ${timeoutSeconds}s: ${commandPreview}`,
        artifacts: [
          {
            kind: "evidence",
            title: "Bash timed out",
            summary: timeoutNotice,
            risk: "medium",
          },
        ],
      };
    }
    const errorMsg = `Spawn error: ${result.error?.message ?? "unknown error"}`;
    return {
      ...(deliveryEffect && { deliveryEffect }),
      result: {
        command,
        exitCode: null,
        stdout: "",
        stderr: errorMsg,
        stdoutTruncated: false,
        stderrTruncated: false,
      },
      displaySummary: `bash error: ${commandPreview}`,
      artifacts: [
        {
          kind: "evidence",
          title: "Bash execution error",
          summary: errorMsg,
          risk: "medium",
        },
      ],
    };
  }

  
  const stdoutCapture = truncateCapture(
    result.stdout ?? "",
    result.stdoutTruncated,
    result.stdoutBytes,
    "STDOUT",
  );
  const stderrCapture = truncateCapture(
    result.stderr ?? "",
    result.stderrTruncated,
    result.stderrBytes,
    "STDERR",
  );
  const stdoutTruncated = stdoutCapture.truncated;
  const stderrTruncated = stderrCapture.truncated;
  const truncatedStdout = stdoutCapture.text;
  const truncatedStderr = stderrCapture.text;

  const exitCode = result.status ?? null;
  recordBashFileReads(input.sessionId, command, exitCode);

  
  const { notFound, commandName } = detectCommandNotFound(
    result.stderr ?? "",
    command,
  );
  if (notFound) {
    const fallbackHint = `Command '${commandName}' not found. Use dedicated tools instead: rg, file.list, file.read.`;
    const finalStderr = truncatedStderr
      ? truncatedStderr + "\n" + fallbackHint
      : fallbackHint;

    return {
      ...(deliveryEffect && { deliveryEffect }),
      result: {
        command,
        exitCode,
        stdout: truncatedStdout,
        stderr: finalStderr,
        stdoutTruncated,
        stderrTruncated: true,
      },
      displaySummary: `bash (exit ${exitCode}): ${commandPreview}`,
      artifacts: [
        {
          kind: "evidence",
          title: "Bash execution",
          summary: fallbackHint,
          risk: exitCode === 0 ? "low" : "medium",
        },
      ],
    };
  }

  
  const summary =
    exitCode === 0
      ? `Command completed successfully.`
      : `Command exited with code ${exitCode}.`;

  return {
    ...(deliveryEffect && { deliveryEffect }),
    result: {
      command,
      exitCode,
      stdout: truncatedStdout,
      stderr: truncatedStderr,
      stdoutTruncated,
      stderrTruncated,
    },
    displaySummary: `bash (exit ${exitCode}): ${commandPreview}`,
    artifacts: [
      {
        kind: "evidence",
        title: "Bash execution",
        summary,
        risk: exitCode === 0 ? "low" : "medium",
      },
    ],
  };
}

import http from "node:http";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { restartTestRuntime } from "../../../../test-fixtures/rust-runtime.js";
import { updateGlobalConfig } from "../../../infrastructure/runtime/config/config-store.js";
import { createServiceTerminal } from "../../../infrastructure/terminals/terminal-service.js";
import { terminalManager } from "../../../infrastructure/terminals/terminal-manager.js";
import {
  BackgroundTaskSupervisor,
  updateTaskWatch,
} from "../background-task-supervisor.js";
import { runCoordinator } from "../run-coordinator.js";
import { agentRuntimeStore } from "../session-store.js";
import { runtimeBus } from "../runtime-bus.js";
import { agentSessionRuntime } from "../session-runtime.js";
import { runtimeFacade } from "../sidecar/runtime-facade.js";
import { ensureSynaxAgentRegistered } from "../synax/index.js";
import { resetAgentRuntimeFixtures } from "./agent-runtime-fixtures.js";

beforeAll(() => {
  
  vi.stubEnv("SYNAX_TOOL_HOST_ENTRY", path.resolve("services/tool-host/main.ts"));
});
afterAll(() => vi.unstubAllEnvs());

it.each([
  { mode: "automatic", exitCode: 0 },
  { mode: "shell-operator", exitCode: 0 },
  { mode: "explicit", exitCode: 7 },
  { mode: "opt-out", exitCode: 0 },
])(
  "handles $mode background follow-up with exit $exitCode",
  async ({ mode, exitCode }) => {
    await resetAgentRuntimeFixtures();
    ensureSynaxAgentRegistered();
    const root = await mkdtemp(path.join(os.tmpdir(), "synax-task-watch-"));
    const session = agentSessionRuntime.create({
      projectId: "project-alpha",
      profileId: "synax",
      prompt: "Watch the build",
      workDir: root,
      permissionTier: "unrestricted",
      sessionMetadata: { mode: "chat" },
    });
    await writeFile(
      path.join(root, "build.cjs"),
      `const fs = require("node:fs");
  setInterval(() => {
    if (!fs.existsSync("release")) return;
    fs.writeFileSync("finished", "build completed");
    process.exit(${exitCode});
  }, 100);`,
    );
    let terminalId =
      mode === "explicit"
        ? (
            await createServiceTerminal(session.id, {
              command: "node build.cjs",
              cwd: root,
            })
          ).id
        : undefined;
    const requests: string[] = [];
    const provider = http.createServer(async (request, response) => {
      let body = "";
      for await (const data of request) body += data;
      requests.push(body);
      const call = requests.length === 1;
      const delta = call
        ? {
            tool_calls: [
              {
                index: 0,
                id: "watch-call",
                type: "function",
                function:
                  mode === "explicit"
                    ? {
                        name: "task_watch",
                        arguments: JSON.stringify({
                          processId: terminalId,
                          nextStep: "Report the build result",
                        }),
                      }
                    : {
                        name: "bash",
                        arguments: JSON.stringify({
                          ...(mode === "shell-operator"
                            ? { command: "node build.cjs &" }
                            : { command: "node build.cjs", background: true }),
                          ...(mode === "opt-out" ? { watch: false } : {}),
                        }),
                      },
              },
            ],
          }
        : { content: "Build result received." };
      response.writeHead(200, { "content-type": "text/event-stream" });
      for (const choice of [
        { delta, finish_reason: null },
        { delta: {}, finish_reason: call ? "tool_calls" : "stop" },
      ])
        response.write(
          `data: ${JSON.stringify({ id: "fixture", object: "chat.completion.chunk", created: 0, model: "fixture", choices: [{ index: 0, ...choice }] })}\n\n`,
        );
      response.end("data: [DONE]\n\n");
    });
    let supervisor = new BackgroundTaskSupervisor();
    const snapshot = () => runtimeFacade.uiSnapshotAuthoritative(session.id);
    try {
      await new Promise<void>((resolve) =>
        provider.listen(0, "127.0.0.1", resolve),
      );
      updateGlobalConfig(
        {
          defaultApiProviderId: "openai",
          providerConnections: {
            openai: {
              providerId: "openai",
              apiKey: "fixture",
              baseUrl: `http://127.0.0.1:${(provider.address() as { port: number }).port}/v1`,
              extra: { kind: "api", apiFormat: "openai", model: "fixture" },
            },
          },
        },
        "task-watch-test",
      );
      supervisor.start();
      const { run } = await runCoordinator.submitAsync(
        session.id,
        { message: "Watch the build" },
        `watch-build-${mode}-${session.id}`,
      );
      if (mode === "opt-out") {
        await vi.waitFor(
          async () => expect((await snapshot()).run?.status).toBe("completed"),
          { timeout: 12000 },
        );
        expect(
          (await snapshot()).session.sessionMetadata?.backgroundTaskWatch,
        ).toBeUndefined();
        const processes = await terminalManager.listAuthoritative(
          session.projectId,
        );
        const terminal = processes.find(
          (item) => item.ownerSessionId === session.id,
        );
        expect(terminal?.state).toBe("active");
        expect(requests).toHaveLength(2);
        return;
      }
      await vi.waitFor(
        async () =>
          expect((await snapshot()).run?.stopReason).toBe(
            "waiting_background_task",
          ),
        { timeout: 12000 },
      );
      const watch = (await snapshot()).session.sessionMetadata
        ?.backgroundTaskWatch as { processId: string };
      terminalId = watch.processId;
      expect(terminalId).toBeTruthy();
      expect(requests).toHaveLength(1);
      await updateTaskWatch(session.id, run.id, "pause");
      await supervisor.stop();
      await writeFile(path.join(root, "release"), "");
      await vi.waitFor(() =>
        expect(terminalManager.get(terminalId!).exitCode).toBe(exitCode),
      );
      expect(await readFile(path.join(root, "finished"), "utf8")).toBe("build completed");
      await vi.waitFor(async () => {
        expect(
          await runtimeFacade.listTerminalHistory(session.projectId),
        ).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              id: terminalId,
              state: "closed",
              exitCode,
            }),
          ]),
        );
      });
      
      
      await expect(
        runCoordinator.submitAsync(
          session.id,
          { message: "stale wake" },
          "stale-wake",
          "continue",
          { unattended: true, watchRunId: run.id },
        ),
      ).rejects.toMatchObject({ code: "WATCH_SUPERSEDED" });
      await updateTaskWatch(session.id, run.id, "resume");
      await agentRuntimeStore.flush();
      agentRuntimeStore.reset();
      await restartTestRuntime();
      expect(
        (await snapshot()).session.sessionMetadata?.backgroundTaskWatch,
      ).toMatchObject({ paused: false, runId: run.id });
      supervisor = new BackgroundTaskSupervisor();
      supervisor.start();
      for (let i = 0; i < 3; i++)
        runtimeBus.emit({
          type: "session_process_changed",
          sessionId: session.id,
        });
      await vi.waitFor(
        async () => {
          const current = await snapshot();
          expect(current.run?.id).not.toBe(run.id);
          expect(current.session.status).toBe("completed");
          expect(
            current.session.sessionMetadata?.backgroundTaskWatch,
          ).toBeNull();
        },
        { timeout: 22000 },
      );
      expect(requests).toHaveLength(2);
      expect(requests[1]).toContain(`Exited with code ${exitCode}`);
      if (mode === "automatic" || mode === "shell-operator")
        expect(requests[1]).toContain("continue the user's request: Watch the build");
    } finally {
      await supervisor.stop();
      const processes = await terminalManager.listAuthoritative(
        session.projectId,
      );
      for (const terminal of processes)
        if (terminal.ownerSessionId === session.id)
          await terminalManager.stop(terminal.id);
      provider.closeAllConnections();
      provider.close();
      await rm(root, { recursive: true, force: true });
    }
  },
  60000,
);

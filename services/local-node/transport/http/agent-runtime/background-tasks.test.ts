import { afterEach, describe, expect, it } from "vitest";
import { Hono } from "hono";
import { artifactsRoutes } from "./artifacts.js";
import {
  prepareOwnedProcess,
  recordOwnedPid,
  releaseOwnedProcess,
} from "../../../modules/agent-runtime/process-ownership.js";
import {
  registerSessionAsyncCommand,
  settleSessionAsyncCommand,
} from "../../../modules/agent-runtime/session-async-commands.js";






function app() {
  const routes = new Hono();
  routes.route("/", artifactsRoutes);
  
  const sessions = new Hono();
  sessions.get("/sessions/:sessionId", (c) => c.json({ session: c.req.param("sessionId") }));
  routes.route("/", sessions);
  return routes;
}

const opened: string[] = [];

afterEach(() => {
  for (const id of opened.splice(0)) releaseOwnedProcess(id);
});

describe("GET /sessions/background-tasks", () => {
  it("lists the sessions whose background tasks still run", async () => {
    const background = prepareOwnedProcess("npm run dev", true, {
      sessionId: "s-bg",
      background: true,
    });
    const foreground = prepareOwnedProcess("rg foo", true, { sessionId: "s-fg" });
    opened.push(background.id, foreground.id);
    recordOwnedPid(background.id, 900);
    recordOwnedPid(foreground.id, 901);

    const response = await app().request("/sessions/background-tasks");

    expect(response.status).toBe(200);
    const body = (await response.json()) as { sessionIds: string[] };
    expect(body.sessionIds).toContain("s-bg");
    
    expect(body.sessionIds).not.toContain("s-fg");
  });

  it("answers the collection instead of reading a session named like it", async () => {
    const response = await app().request("/sessions/background-tasks");

    expect(response.status).toBe(200);
    expect(await response.json()).not.toHaveProperty("session");
  });

  it("drops a session once its last background task exits", async () => {
    const background = prepareOwnedProcess("npm run dev", true, {
      sessionId: "s-bg",
      background: true,
    });
    recordOwnedPid(background.id, 902);
    const response = await app().request("/sessions/background-tasks");
    expect(((await response.json()) as { sessionIds: string[] }).sessionIds).toContain("s-bg");

    releaseOwnedProcess(background.id);
    const settled = await app().request("/sessions/background-tasks");

    expect(((await settled.json()) as { sessionIds: string[] }).sessionIds).not.toContain("s-bg");
  });

  it("marks a session whose async command the tool host is running", async () => {
    registerSessionAsyncCommand({
      sessionId: "s-async",
      commandTaskId: "cmd_sidebar",
      command: "sleep 30",
    });

    const running = await app().request("/sessions/background-tasks");
    expect(((await running.json()) as { sessionIds: string[] }).sessionIds).toContain("s-async");

    settleSessionAsyncCommand({ sessionId: "s-async", commandTaskId: "cmd_sidebar", exitCode: 0 });
    const settled = await app().request("/sessions/background-tasks");

    expect(((await settled.json()) as { sessionIds: string[] }).sessionIds).not.toContain("s-async");
  });
});

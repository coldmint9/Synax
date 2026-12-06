

import http from "node:http";
import type { AddressInfo, Socket } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { buildLoopToolSet } from "../../../local-node/modules/agent-runtime/loop-ai-tools.js";
import { ToolCatalog } from "../../manifest.js";
import { SessionRegistry } from "../../session-registry.js";
import { createGatewayProvider } from "./gateway-provider.js";

interface RecordedRequest {
  body: string;
}

interface FakeGateway {
  baseUrl: string;
  requests: RecordedRequest[];
  close(): Promise<void>;
}

const gateways: FakeGateway[] = [];
const WORKSPACE = "/tmp/gateway-workspace";
const SESSION = "session-1";

async function startFakeGateway(): Promise<FakeGateway> {
  const requests: RecordedRequest[] = [];
  const sockets = new Set<Socket>();
  const server = http.createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      requests.push({ body: Buffer.concat(chunks).toString("utf8") });
      response.writeHead(200, { "content-type": "application/x-ndjson" });
      response.end('{"type":"result","result":{"ok":true}}\n');
    });
  });
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const gateway: FakeGateway = {
    baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    requests,
    async close() {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
  gateways.push(gateway);
  return gateway;
}

afterEach(async () => {
  for (const gateway of gateways.splice(0)) await gateway.close();
});

function hostFor(gateway: FakeGateway, tools: { name: string }[]) {
  const catalog = new ToolCatalog([
    createGatewayProvider({ baseUrl: gateway.baseUrl, token: "token", tools }),
  ]);
  return { catalog, registry: new SessionRegistry(catalog.sessionProviders(), catalog) };
}

async function ensure(
  host: ReturnType<typeof hostFor>,
  allowedTools: string[],
  readOnly = false,
) {
  const ensured = await host.registry.ensure({
    sessionId: SESSION,
    workspaceRoot: WORKSPACE,
    allowedTools,
    readOnly,
  });
  
  host.catalog.rememberSession(ensured.session);
  return ensured;
}

async function executeThroughRegistry(
  registry: SessionRegistry,
  tool: string,
  index: number,
) {
  const begun = registry.beginCall({
    requestId: `req-${index}`,
    sessionId: SESSION,
    runId: "run-1",
    callId: `call-${index}`,
    tool,
    input: { probe: tool },
    deadlineMs: 2_000,
  });
  if (begun.kind !== "execute") throw new Error("expected a fresh call");
  const { call } = begun;
  const output = await call.handle.execute(call.input, {
    requestId: call.requestId,
    sessionId: call.sessionId,
    runId: call.runId,
    callId: call.callId,
    workspaceRoot: call.workspaceRoot,
    readOnly: call.readOnly,
    unrestricted: false,
    deadlineMs: call.deadlineMs,
    deadline: Date.now() + call.deadlineMs,
    signal: call.signal,
    metadata: call.metadata,
    progress: () => undefined,
    emitProgress: () => undefined,
  });
  registry.finishCall(call.requestId, {
    ok: true,
    result: output.result,
    isError: output.isError === true,
  });
  return output;
}

describe("gateway name admission", () => {
  it("admits a model-safe name and dispatches its dotted id", async () => {
    const gateway = await startFakeGateway();
    const host = hostFor(gateway, [{ name: "plan.propose" }]);

    const ensured = await ensure(host, ["plan_propose"]);

    expect(ensured.session.allowedTools).toEqual(["plan_propose"]);
    expect(host.catalog.claims("plan_propose")).toBe(true);
    expect(host.catalog.manifest(SESSION).map((entry) => entry.name)).toEqual([
      "plan_propose",
    ]);

    await executeThroughRegistry(host.registry, "plan_propose", 0);

    expect(JSON.parse(gateway.requests[0]!.body)).toMatchObject({
      sessionId: SESSION,
      toolName: "plan.propose",
    });
  });

  it("still admits and dispatches a dotted name", async () => {
    const gateway = await startFakeGateway();
    const host = hostFor(gateway, [{ name: "plan.propose" }]);

    const ensured = await ensure(host, ["plan.propose"]);

    expect(ensured.session.allowedTools).toEqual(["plan.propose"]);
    expect(host.catalog.manifest(SESSION).map((entry) => entry.name)).toEqual([
      "plan.propose",
    ]);

    await executeThroughRegistry(host.registry, "plan.propose", 0);

    expect(JSON.parse(gateway.requests[0]!.body).toolName).toBe("plan.propose");
  });

  it("drops an unknown name and keeps the alias reachable", async () => {
    const gateway = await startFakeGateway();
    const host = hostFor(gateway, [{ name: "plan.propose" }]);

    const ensured = await ensure(host, ["plan_propose", "not.owned"]);

    expect(ensured.session.allowedTools).toEqual(["plan_propose"]);
    expect(host.catalog.manifest(SESSION).map((entry) => entry.name)).toEqual([
      "plan_propose",
    ]);
    expect(() =>
      host.registry.beginCall({
        requestId: "req-unknown",
        sessionId: SESSION,
        runId: "run-1",
        callId: "call-unknown",
        tool: "not.owned",
      }),
    ).toThrow(/not allowed/);
  });
});

describe("engine-shaped names", () => {
  it("resolves buildNativeStepContext names through admission to dotted ids", async () => {
    const authorityIds = [
      "plan.propose",
      "mode.switch",
      "git.pr.read",
    ];
    const loopTools = buildLoopToolSet(
      authorityIds.map((id) => ({
        id,
        label: id,
        description: id,
        category: "task" as const,
        mutability: "write" as const,
        resumeBehavior: "none" as const,
      })),
      undefined,
      { stableNames: true },
    );
    const modelNames = authorityIds.map(
      (id) => loopTools.resolveModelToolName(id)!,
    );
    authorityIds.forEach((id, index) => {
      expect(loopTools.resolveToolId(modelNames[index]!)).toBe(id);
    });

    const gateway = await startFakeGateway();
    const host = hostFor(
      gateway,
      authorityIds.map((name) => ({ name })),
    );

    const ensured = await ensure(host, modelNames);

    expect(ensured.session.allowedTools).toEqual(modelNames);
    expect(host.catalog.manifest(SESSION).map((entry) => entry.name)).toEqual(
      modelNames,
    );
    for (const [index, name] of modelNames.entries()) {
      await executeThroughRegistry(host.registry, name, index);
    }
    expect(
      gateway.requests.map(
        (request) => JSON.parse(request.body).toolName as string,
      ),
    ).toEqual(authorityIds);
  });
});

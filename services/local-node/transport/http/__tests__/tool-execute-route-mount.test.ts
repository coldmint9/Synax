import { Hono } from "hono";
import { afterEach, expect, it } from "vitest";
import {
  GATEWAY_TOOL_EXECUTE_PATH,
  setToolHostControlToken,
} from "../../../modules/agent-runtime/tool-execute-route.js";
import { agentRuntimeRoutes, gatewayToolExecuteRoutes } from "../agent-runtime/index.js";

const CONTROL_TOKEN = "control-token-0123456789abcdef";


function fullApp(): Hono {
  return new Hono()
    .route("/api/agent-runtime", agentRuntimeRoutes)
    .route("/", gatewayToolExecuteRoutes);
}


function callbackUrl(): string {
  return `http://127.0.0.1:3210${GATEWAY_TOOL_EXECUTE_PATH}`;
}

function post(
  app: Hono,
  authorization?: string,
  body: unknown = {
    sessionId: "session-1",
    toolName: "kanban.query",
    input: {},
  },
) {
  return app.request(callbackUrl(), {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(authorization ? { authorization } : {}),
    },
    body: JSON.stringify(body),
  });
}

afterEach(() => setToolHostControlToken(undefined));

it("reaches the handler at the supervisor's bare-root callback URL", async () => {
  const response = await post(fullApp());

  expect(response.status).toBe(503);
  expect(await response.json()).toMatchObject({
    error: { code: "GATEWAY_NOT_CONFIGURED" },
  });
});

it("rejects a wrong bearer at the real callback URL", async () => {
  setToolHostControlToken(CONTROL_TOKEN);
  const response = await post(fullApp(), "Bearer wrong-token");

  expect(response.status).toBe(401);
  expect(await response.json()).toMatchObject({
    error: { code: "UNAUTHORIZED" },
  });
});

it("accepts the registered control token at the real callback URL", async () => {
  setToolHostControlToken(CONTROL_TOKEN);
  const response = await post(fullApp(), `Bearer ${CONTROL_TOKEN}`, {});

  expect(response.status).toBe(400);
  expect(await response.json()).toMatchObject({
    error: { code: "INVALID_REQUEST" },
  });
});

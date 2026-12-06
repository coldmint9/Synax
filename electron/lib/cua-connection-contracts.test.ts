import { describe, expect, it } from "vitest";
import {
  CUA_CONNECTION_REQUEST_MESSAGE,
  isCuaConnectionRequest,
} from "./cua-connection-contracts.js";


import { CUA_CONNECTION_REQUEST_MESSAGE as SIDECAR_MESSAGE } from "../../services/local-node/infrastructure/mcp/cua-connection-request.js";

describe("Cua connection request contract", () => {
  it("matches the message the API sidecar sends", () => {
    expect(CUA_CONNECTION_REQUEST_MESSAGE).toBe(SIDECAR_MESSAGE);
  });

  it("only accepts the request message", () => {
    expect(
      isCuaConnectionRequest({ type: CUA_CONNECTION_REQUEST_MESSAGE }),
    ).toBe(true);
    expect(isCuaConnectionRequest({ type: "synax:session-notifications" })).toBe(
      false,
    );
    expect(isCuaConnectionRequest({ type: null })).toBe(false);
    expect(isCuaConnectionRequest(null)).toBe(false);
    expect(isCuaConnectionRequest("synax:cua-connection-request")).toBe(false);
  });
});

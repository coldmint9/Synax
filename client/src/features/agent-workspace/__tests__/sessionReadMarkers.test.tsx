import { beforeEach, describe, expect, it } from "vitest";
import { renderHook } from "@testing-library/react";
import { useAgentSessionStore } from "../state/agentSessionStore";
import { readMarkersForProject, useSessionReadMarkers } from "../sessionReadMarkers";



const storageKey = (projectId: string) => `synax-session-read-markers:${projectId}`;
const readAt = (marker: string) => ({ done: marker });

describe("session read markers per workspace", () => {
  beforeEach(() => {
    localStorage.clear();
    useAgentSessionStore.setState({ projectId: "current", readSessionMarkers: readAt("live") });
  });

  it("reads the live markers of the workspace on screen", () => {
    localStorage.setItem(storageKey("current"), JSON.stringify(readAt("stale")));
    const view = renderHook(() => useSessionReadMarkers("current"));
    expect(view.result.current).toEqual(readAt("live"));
  });

  it("reads a background workspace's own persisted markers, not the active ones", () => {
    localStorage.setItem(storageKey("other"), JSON.stringify(readAt("other-read")));
    const view = renderHook(() => useSessionReadMarkers("other"));
    expect(view.result.current).toEqual(readAt("other-read"));
    expect(view.result.current).not.toEqual(readAt("live"));
  });

  it("falls back to the active markers when no workspace is named", () => {
    const view = renderHook(() => useSessionReadMarkers(""));
    expect(view.result.current).toEqual(readAt("live"));
    expect(readMarkersForProject(null, "current", readAt("live"))).toEqual(readAt("live"));
  });
});

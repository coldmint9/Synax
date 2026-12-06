import { describe, expect, it } from "vitest";
import { skipsBusinessRefresh } from "../business-refresh-policy.js";

describe("skipsBusinessRefresh", () => {
  it("keeps health and log reads responsive", () => {
    expect(skipsBusinessRefresh("/api/health")).toBe(true);
    expect(skipsBusinessRefresh("/api/logs/runtime")).toBe(true);
  });

  it("answers the storage upgrade probe while the sidecar imports", () => {
    expect(skipsBusinessRefresh("/api/agent-runtime/storage-upgrade")).toBe(true);
  });

  it("lets the wizard read progress and resume an interrupted copy without the store", () => {
    expect(skipsBusinessRefresh("/api/data-migration")).toBe(true);
    expect(skipsBusinessRefresh("/api/data-migration/start")).toBe(true);
  });

  it("lets a keystroke-driven file search reach ripgrep directly", () => {
    expect(skipsBusinessRefresh("/api/projects/project-alpha/search/files")).toBe(
      true,
    );
    expect(
      skipsBusinessRefresh("/api/projects/project-alpha/search/files/"),
    ).toBe(true);
    expect(skipsBusinessRefresh("/api/projects/a%20b/search/files")).toBe(true);
  });

  it("leaves every route that reads configuration on the refresh path", () => {
    expect(skipsBusinessRefresh("/api/projects/project-alpha/settings")).toBe(
      false,
    );
    expect(
      skipsBusinessRefresh("/api/projects/project-alpha/search/files/extra"),
    ).toBe(false);
    expect(skipsBusinessRefresh("/api/agent-runtime/sessions/search")).toBe(
      false,
    );
    expect(skipsBusinessRefresh("/api/config/global")).toBe(false);
  });
});

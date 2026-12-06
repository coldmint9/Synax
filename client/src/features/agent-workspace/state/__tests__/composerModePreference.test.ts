import { beforeEach, describe, expect, it } from "vitest";
import {
  COMPOSER_MODE_PREFERENCE_KEY,
  readLastComposerMode,
  rememberLastComposerMode,
  useComposerModePreference,
} from "../composerModePreference";

describe("composer mode preference", () => {
  beforeEach(() => {
    localStorage.clear();
    useComposerModePreference.setState({ lastMode: "chat" });
  });

  it("falls back to chat when nothing was recorded", () => {
    expect(readLastComposerMode()).toBe("chat");
  });

  it("remembers the picked mode so the next new session inherits it", () => {
    rememberLastComposerMode("super");
    expect(readLastComposerMode()).toBe("super");
    expect(localStorage.getItem(COMPOSER_MODE_PREFERENCE_KEY)).toContain(
      "super",
    );
  });

  it("keeps its own storage key instead of borrowing the permission tier one", () => {
    rememberLastComposerMode("goal");
    expect(COMPOSER_MODE_PREFERENCE_KEY).not.toContain("permission");
    expect(localStorage.getItem(COMPOSER_MODE_PREFERENCE_KEY)).toContain("goal");
  });

  it("ignores a stored value that is not a pickable mode", () => {
    useComposerModePreference.setState({ lastMode: "plan" as never });
    expect(readLastComposerMode()).toBe("chat");
  });

  it("never remembers a host-driven mode", () => {
    rememberLastComposerMode("plan" as never);
    expect(readLastComposerMode()).toBe("chat");
  });
});

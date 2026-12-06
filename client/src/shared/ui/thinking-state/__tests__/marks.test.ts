import { describe, expect, it } from "vitest";
import { THINKING_STATE_LIVE, THINKING_STATE_STATIC, type ThinkingStateId } from "../marks";

const STATES: ThinkingStateId[] = ["think", "wait", "act", "read", "write", "done", "error"];

describe("thinking state markup", () => {
  it("keeps currentColor circles in every static pose, without SMIL", () => {
    for (const state of STATES) {
      const markup = THINKING_STATE_STATIC[state];
      expect(markup, state).toContain("<circle");
      expect(markup, state).toContain("currentColor");
      expect(markup, state).not.toContain("<animate");
    }
  });

  it("inlines SMIL on the looping live marks", () => {
    expect(THINKING_STATE_LIVE.think).toContain("animateMotion");
    for (const state of ["wait", "act", "read", "write"] as const) {
      expect(THINKING_STATE_LIVE[state], state).toContain("<animate");
    }
  });

  it("parks animateMotion dots at the path start so the first frame is not at the origin", () => {
    for (const state of ["think", "act", "read", "write"] as const) {
      const markup = THINKING_STATE_LIVE[state];
      expect(markup, state).toContain('<g transform="translate(');
      expect(markup, state).toContain('path="M0.00,0.00');
      expect(markup, state).toMatch(/<g transform="translate\([^"]+\)"><circle/);
    }
    expect(THINKING_STATE_LIVE.act).toContain("A9,3.35");
  });
});

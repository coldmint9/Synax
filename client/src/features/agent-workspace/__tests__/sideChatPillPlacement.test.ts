import postcss from "postcss";
import { describe, expect, it } from "vitest";
import css from "../workPage.css?raw";

const stylesheet = postcss.parse(css);

function declaration(selector: string, property: string) {
  let value: string | undefined;
  stylesheet.walkRules(rule => {
    if (rule.selector.replace(/\s+/g, " ").trim() !== selector) return;
    rule.walkDecls(property, declaration => {
      value = declaration.value.replace(/\s+/g, " ").trim();
    });
  });
  return value;
}

describe("conversation edge tabs", () => {
  it("anchor below the workspace tab strip instead of the turn rail's centre band", () => {
    
    expect(declaration(".work-conversation-surface", "position")).toBe("relative");
    expect(declaration(".work-edge-tabs", "top")).toBe("0.5rem");
    expect(declaration(".work-edge-tabs", "transform")).toBeUndefined();
    expect(declaration(".work-edge-tabs", "right")).toBe("0");
  });

  it("clear the floating file chips when a document viewer owns the surface", () => {
    expect(
      declaration(
        ".work-conversation-surface:has(.file-pill-bar) .work-edge-tabs",
        "top",
      ),
    ).toBe("calc(2.375rem + 0.5rem)");
  });

  it("stack the collapsed side chat under the subagent entry instead of overlapping", () => {
    expect(declaration(".work-edge-tabs", "flex-direction")).toBe("column");
    expect(declaration(".side-chat-pill", "position")).toBeUndefined();
    expect(declaration(".side-chat-pill", "top")).toBeUndefined();
    expect(declaration(".side-chat-pill", "right")).toBeUndefined();
  });
});

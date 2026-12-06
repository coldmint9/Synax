import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import postcss from "postcss";
import { describe, expect, it } from "vitest";










const flow = postcss.parse(
  readFileSync(resolve(import.meta.dirname, "../conversationFlow.css"), "utf8"),
);
const shared = postcss.parse(
  readFileSync(
    resolve(import.meta.dirname, "../../../shared/ui/beautiful-ui/activities.css"),
    "utf8"),
);


function declarations(root: postcss.Root, selector: string): Record<string, string> {
  const values: Record<string, string> = {};
  root.walkRules((rule) => {
    
    if (rule.parent?.type !== "root") return;
    if (!rule.selectors.includes(selector)) return;
    rule.walkDecls((decl) => {
      values[decl.prop] = decl.value.trim();
    });
  });
  return values;
}


function recordHoverSelectors(): string[] {
  const selectors: string[] = [];
  for (const root of [shared, flow]) {
    root.walkRules((rule) => {
      rule.selectors?.forEach((selector) => {
        if (selector.includes(".bui-tool") && selector.includes(":hover"))
          selectors.push(selector);
      });
    });
  }
  return selectors;
}

describe("tool call record hit area", () => {
  it("sizes the record to its own text instead of the whole line", () => {
    const trigger = declarations(flow, ".bui-tool .bui-tool-trigger");
    expect(trigger.width).toBe("fit-content");
    
    expect(trigger["max-width"]).toBe("100%");
    
    expect(declarations(shared, ".bui-tool-trigger").width).toBe("100%");
  });

  it("keeps the row box full width so an opened record still has room", () => {
    const row = declarations(flow, ".bui-tool");
    expect(row.width).toBeUndefined();
    expect(row["max-width"]).toBeUndefined();
    expect(row.display).not.toBe("inline-flex");
  });

  it("hovers the label's controls, never the empty rest of the line", () => {
    const controls = [
      
      ".bui-tool-group-heading",
      ".bui-tool-trigger",
      ".bui-tool-disclosure",
      ".bui-tool-target",
      ".bui-subagent-object",
    ];
    const rowWide = recordHoverSelectors().filter(
      (selector) => !controls.some((control) => selector.includes(control)),
    );
    
    expect(rowWide).toEqual([]);
  });
});

describe("conversation flow scroll ownership", () => {
  it("keeps the record list out of its own scroll surface", () => {
    const list = declarations(flow, ".session-process-list");
    
    
    
    expect(list["max-height"]).toBeUndefined();
    expect(list["overflow-y"]).toBeUndefined();
    expect(list["overflow"]).toBeUndefined();
    expect(list.overscroll).toBeUndefined();
    expect(list["overscroll-behavior"]).toBeUndefined();
    
    expect(list.display).toBe("block");
  });
});

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import postcss from "postcss";
import { expect, it } from "vitest";








const root = postcss.parse(
  readFileSync(resolve(import.meta.dirname, "../sessionSidePanel.css"), "utf8"),
);

function declarations(selector: string): Record<string, string> {
  const target = selector.replace(/\s+/g, " ");
  const values: Record<string, string> = {};
  root.walkRules((rule) => {
    if (!rule.selectors.some((item) => item.replace(/\s+/g, " ") === target)) return;
    rule.walkDecls((decl) => {
      values[decl.prop] = decl.value.trim();
    });
  });
  return values;
}

it("runs the drawer edge to edge with no outer card of its own", () => {
  const panel = declarations(".session-side-panel");
  expect(panel.padding).toBeUndefined();
  expect(panel["border-radius"]).toBeUndefined();
  expect(panel["box-shadow"]).toBeUndefined();
  
  expect(panel["border-left"]).toBe("1px solid var(--work-line)");
  expect(panel.background).toBe("var(--background)");

  
  const content = declarations(".session-side-panel-content");
  expect(content["border-radius"]).toBeUndefined();
  expect(content["box-shadow"]).toBeUndefined();
  expect(content.background).toBeUndefined();
  expect(content.padding).toBeUndefined();
});

it("keeps no inset presentation variant to bring the card back", () => {
  const inset: string[] = [];
  root.walkRules((rule) => {
    for (const selector of rule.selectors) {
      if (selector.includes("data-presentation")) inset.push(selector);
    }
  });
  expect(inset).toEqual([]);
});

it("still collapses to nothing without leaving a gap", () => {
  const collapsed = declarations(".session-side-panel[data-collapsed=\"true\"]");
  expect(collapsed["flex-basis"]).toBe("0");
  expect(collapsed.padding).toBe("0");
  expect(collapsed.background).toBe("transparent");
  expect(collapsed["border-left-color"]).toBe("transparent");
});

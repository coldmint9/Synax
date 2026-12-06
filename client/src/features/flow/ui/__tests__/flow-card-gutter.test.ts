import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import postcss from "postcss";
import { expect, it } from "vitest";








const root = postcss.parse(readFileSync(resolve(import.meta.dirname, "../flow.css"), "utf8"));

function declarations(selector: string): Record<string, string> {
  const values: Record<string, string> = {};
  root.walkRules((rule) => {
    if (!rule.selectors.includes(selector)) return;
    rule.walkDecls((decl) => { values[decl.prop] = decl.value.trim(); });
  });
  return values;
}


function horizontal(value: string | undefined): [string, string] {
  const parts = (value ?? "").split(/\s+/).filter(Boolean);
  const right = parts[1] ?? parts[0];
  return [parts[3] ?? right ?? "", right ?? ""];
}

const BANDS = [
  [".flow-card > .hd", "padding"],
  [".flow-card > .bd", "padding"],
  [".flow-card > .ft", "padding"],
  [".flow-card > .err", "margin"],
  [".flow-card > .why", "padding"],
  [".flow-files", "padding"],
  [".flow-session-text", "margin"],
  [".flow-session-chain", "padding"],
  [".flow-handoffs", "padding"],
] as const;

it("gives every band of a card the same horizontal gutter", () => {
  const card = declarations(".flow-card");
  expect(card["--card-gutter"]).toBe("16px");
  for (const [selector, prop] of BANDS) {
    expect({ selector, edges: horizontal(declarations(selector)[prop]) }).toEqual({
      selector,
      edges: ["var(--card-gutter)", "var(--card-gutter)"],
    });
  }
});

it("keeps the horizontal gutter out of the vertical rhythm", () => {
  
  for (const [selector] of BANDS) {
    const props = Object.keys(declarations(selector));
    expect(props.filter((prop) => /^(padding|margin)-(left|right)$/.test(prop))).toEqual([]);
  }
});

it("pads the summary itself, because it never is a direct card body", () => {
  const summary = declarations(".flow-result");
  expect(horizontal(summary.padding)).toEqual(["var(--card-gutter)", "var(--card-gutter)"]);
});

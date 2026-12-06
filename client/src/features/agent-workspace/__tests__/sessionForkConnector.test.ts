import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import postcss from "postcss";

const base = readFileSync(resolve(import.meta.dirname, "../../../index.css"), "utf8");




function declarations(selector: string) {
  const target = selector.replace(/\s+/g, " ");
  const values: Record<string, string> = {};
  postcss.parse(base).walkRules((rule) => {
    if (rule.parent?.type !== "root") return;
    if (!rule.selectors.some((item) => item.replace(/\s+/g, " ") === target)) return;
    rule.walkDecls((decl) => { values[decl.prop] = decl.value; });
  });
  return values;
}

const FORK = '.session-list-item--child[data-depth="1"][data-fork]';
const RAIL = `.workspace-sidebar__sessions ${FORK}`;
const LAST = `${FORK}[data-tree-last="true"]`;

const CENTER = "var(--session-title-line-center)";
const RISE = "var(--session-fork-rise)";
const RADIUS = "var(--session-fork-radius)";
const RADIUS_PROP = "--session-fork-radius";
const RISE_PROP = "--session-fork-rise";

function px(value: string | undefined) {
  const match = /^([\d.]+)px$/.exec(value ?? "");
  return match ? Number(match[1]) : Number.NaN;
}

describe("fork connector geometry", () => {
  it("turns the row's connector into a quarter arc instead of a 1px rule", () => {
    const after = declarations(`${FORK}::after`);
    
    
    expect(after["border-bottom-left-radius"]).toBe(RADIUS);
    expect(after["border-left"]).toBe("1px solid var(--session-fork-line)");
    expect(after["border-bottom"]).toBe("1px solid var(--session-fork-line)");
    expect(after.height).toBe(RADIUS);
    expect(after.top).toBe(`calc(${CENTER} - ${RADIUS})`);
    
    expect(after.background).toBe("transparent");
  });

  it("keeps the vertical stem on ::before so stacked rows stay connected", () => {
    const before = declarations(`${FORK}::before`);
    expect(before.background).toBe("var(--session-fork-line)");
    expect(before.top).toBe(`calc(-1 * ${RISE})`);
    expect(before.bottom).toBe("0");
    expect(before.width).toBe("1px");
    expect(before.height).toBeUndefined();
  });

  it("ends the last child's stem where the arc starts", () => {
    const last = declarations(`${LAST}::before`);
    const after = declarations(`${FORK}::after`);
    expect(last.bottom).toBe("auto");
    expect(last.height).toContain(RADIUS);
    
    
    expect(last.height).toBe(`calc(${CENTER} + ${RISE} - ${RADIUS})`);
    expect(after.top).toBe(`calc(${CENTER} - ${RADIUS})`);
  });

  it("keeps a horizontal run into the row and rounds the rail the same way", () => {
    const after = declarations(`${FORK}::after`);
    expect(px(after.width)).toBeGreaterThan(px(declarations(FORK)[RADIUS_PROP]));
    expect(px(after.width)).toBeGreaterThan(px(declarations(RAIL)[RADIUS_PROP]));
    expect(Number.parseFloat(after.left) + px(after.width)).toBeLessThan(0);
    expect(declarations(`${FORK}::before`).left).toBe(after.left);
    expect(declarations(RAIL)[RISE_PROP]).toBe("4px");
  });
});

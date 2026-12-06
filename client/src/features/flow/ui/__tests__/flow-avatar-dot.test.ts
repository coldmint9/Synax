import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import postcss from "postcss";
import type { AtRule, Container, Rule } from "postcss";
import { expect, it } from "vitest";








const root = postcss.parse(readFileSync(resolve(import.meta.dirname, "../flow.css"), "utf8"));

const DOT = ".flow-av.busy::after";
const STACK = ".workspace-sidebar__faces";
const STACK_DOT = ".workspace-sidebar__faces[data-live]::after";
const REDUCED = "(prefers-reduced-motion: reduce)";


function rules(): Array<{ rule: Rule; media: string }> {
  const found: Array<{ rule: Rule; media: string }> = [];
  root.walkRules((rule) => {
    const media: string[] = [];
    let parent: Container | undefined = rule.parent as Container | undefined;
    while (parent && parent.type !== "root") {
      if (parent.type === "atrule") media.push((parent as AtRule).params);
      parent = parent.parent as Container | undefined;
    }
    found.push({ rule, media: media.join(" and ") });
  });
  return found;
}


function declarations(selector: string): Record<string, string> {
  const values: Record<string, string> = {};
  for (const { rule, media } of rules()) {
    if (media !== "" || !rule.selectors.includes(selector)) continue;
    rule.walkDecls((decl) => { values[decl.prop] = decl.value.trim(); });
  }
  return values;
}


function mediaDeclarations(selector: string, params: string): Record<string, string> | null {
  for (const { rule, media } of rules()) {
    if (media !== params || !rule.selectors.includes(selector)) continue;
    const values: Record<string, string> = {};
    rule.walkDecls((decl) => { values[decl.prop] = decl.value.trim(); });
    return values;
  }
  return null;
}

const beat = root.nodes.find(
  (node): node is AtRule => node.type === "atrule" && node.name === "keyframes" && node.params === "flow-beat",
);

it("draws the busy dot in the success green, not the member hue", () => {
  const dot = declarations(DOT);
  expect(dot.background).toBe("var(--ok, var(--theme-success, #00a240))");
  
  expect(dot.background).not.toContain("oklch");
  expect(dot.background).not.toContain("--h");
  expect(dot.background).not.toContain("--av-");
});

it("keeps the dot's ring and its breath", () => {
  const dot = declarations(DOT);
  expect(dot["box-shadow"]).toBe("0 0 0 2px var(--panel, var(--theme-surface, #fff))");
  expect(dot.animation).toContain("flow-beat");
});

it("breathes on opacity alone", () => {
  expect(beat).toBeDefined();
  const frames: Array<{ selector: string; props: Record<string, string> }> = [];
  beat!.walkRules((rule) => {
    const props: Record<string, string> = {};
    rule.walkDecls((decl) => { props[decl.prop] = decl.value.trim(); });
    frames.push({ selector: rule.selector, props });
  });
  expect(frames).toEqual([
    { selector: "0%, 100%", props: { opacity: "1" } },
    { selector: "50%", props: { opacity: "0.55" } },
  ]);
  const props: string[] = [];
  beat!.walkDecls((decl) => { props.push(decl.prop); });
  expect(props).not.toContain("transform");
});

it("stops the breath under reduced motion without hiding either dot", () => {
  for (const selector of [DOT, STACK_DOT]) {
    const reduced = mediaDeclarations(selector, REDUCED);
    
    expect({ selector, reduced }).toEqual({ selector, reduced: { animation: "none" } });
    
    const base = declarations(selector);
    expect(Object.keys(base).filter((prop) => /^(display|opacity|visibility)$/.test(prop))).toEqual([]);
    
    expect(base.content).toBe('""');
  }
});

it("gives the group stack one dot on the container", () => {
  expect(declarations(STACK).position).toBe("relative");
  const dot = declarations(STACK_DOT);
  expect(dot).toMatchObject({
    right: "-2px",
    bottom: "-2px",
    width: "7px",
    height: "7px",
    "border-radius": "50%",
    background: "var(--ok, var(--theme-success, #00a240))",
  });
  expect(dot["box-shadow"]).toContain("0 0 0 2px var(--panel");
  expect(dot.animation).toContain("flow-beat");
});

it("hangs the group dot on no face, so an empty group shows it once", () => {
  const perFace = rules()
    .map(({ rule }) => rule.selectors)
    .filter((selectors) => selectors.some((selector) =>
      selector.includes("workspace-sidebar__faces") && selector.includes("flow-av") && selector.includes("::after")));
  expect(perFace).toEqual([]);
});

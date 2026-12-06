import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import postcss from "postcss";
import { expect, it } from "vitest";

const here = import.meta.dirname;
const sheet = postcss.parse(readFileSync(resolve(here, "../workPage.css"), "utf8"));

function declarations(selector: string, prop: string): string[] {
  const values: string[] = [];
  sheet.walkRules(selector, (rule) => {
    rule.walkDecls(prop, (declaration) => {
      values.push(declaration.value);
    });
  });
  return values;
}

const LITERAL_COLOR = /#[0-9a-f]{3,8}\b|rgb\(|hsl\(\s*\d/;
const TRANSLUCENT = /transparent|\/\s*[\d.]+/;




it("paints the bubble and its border with one opaque accent colour", () => {
  const token = declarations(".session-user-message", "--user-bubble-fill");
  expect(token).toHaveLength(1);
  expect(token[0]).toContain("hsl(var(--primary))");
  expect(token[0]).not.toMatch(LITERAL_COLOR);
  expect(token[0]).not.toMatch(TRANSLUCENT);

  
  for (const prop of ["background-color", "border-color"]) {
    expect(declarations(".session-user-message", prop)).toEqual(["var(--user-bubble-fill)"]);
  }
});


it("keeps colour out of the dark override", () => {
  for (const prop of ["background-color", "background", "border-color", "--user-bubble-fill"]) {
    expect(declarations(".dark .session-user-message", prop)).toEqual([]);
  }
});


it("leaves the colour to the sheet, not to per-site utilities", () => {
  const sites = [
    resolve(here, "../UserMessageBlock.tsx"),
  ];
  for (const site of sites) {
    const line = readFileSync(site, "utf8")
      .split("\n")
      .find((text) => text.includes("className=") && text.includes("session-user-message"));
    expect(line, site).toBeDefined();
    expect(line, site).not.toMatch(/bg-primary\/|border-primary\//);
    expect(line, site).not.toMatch(LITERAL_COLOR);
  }
});

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import postcss from "postcss";
import { expect, it } from "vitest";

const sheet = postcss.parse(readFileSync(resolve(import.meta.dirname, "../../../index.css"), "utf8"));

it("keeps running status visible without animating the title or its overflow copy", () => {
  sheet.walkRules((rule) => {
    if (!rule.selector.includes("session-list-title")) return;
    rule.walkDecls("animation", (declaration) => expect(declaration.value).toBe("none"));
  });
  const colors: string[] = [];
  sheet.walkRules(".session-list-dot--run", (rule) => {
    rule.walkDecls("background", (declaration) => { colors.push(declaration.value); });
  });
  expect(colors).toEqual(["hsl(var(--run))", "Highlight"]);
});

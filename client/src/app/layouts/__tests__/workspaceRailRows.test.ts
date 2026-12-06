import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import postcss from "postcss";
import { expect, it } from "vitest";

const base = postcss.parse(
  readFileSync(resolve(import.meta.dirname, "../../../index.css"), "utf8"),
);


function declarations(selector: string) {
  const target = selector.replace(/\s+/g, " ");
  const values: Record<string, string> = {};
  base.walkRules((rule) => {
    if (!rule.selectors.some((item) => item.replace(/\s+/g, " ") === target)) return;
    rule.walkDecls((decl) => {
      values[decl.prop] = decl.value;
    });
  });
  return values;
}



function topLevelDeclarations(selector: string) {
  const target = selector.replace(/\s+/g, " ");
  const values: Record<string, string> = {};
  base.walkRules((rule) => {
    if (rule.parent?.type !== "root") return;
    if (!rule.selectors.some((item) => item.replace(/\s+/g, " ") === target))
      return;
    rule.walkDecls((decl) => {
      values[decl.prop] = decl.value;
    });
  });
  return values;
}





function rowsBoxDisplay({ hidden }: { hidden: boolean }) {
  const shapes = [
    /^\.workspace-sidebar__scroll > \.workspace-sidebar__level > div$/,
    /^\.workspace-sidebar__scroll > \.workspace-sidebar__level > div\[hidden\]$/,
  ];
  let winner = { weight: -1 } as { weight: number; display: string | undefined };
  base.walkRules((rule) => {
    for (const selector of rule.selectors) {
      const normalized = selector.replace(/\s+/g, " ").trim();
      const shape = shapes.findIndex((item) => item.test(normalized));
      if (shape < 0) continue;
      
      if (shape === 1 && !hidden) continue;
      rule.walkDecls("display", (decl) => {
        const weight = (normalized.match(/[.[]/g) ?? []).length;
        if (weight >= winner.weight) winner = { weight, display: decl.value };
      });
    }
  });
  return winner.display;
}

it("widens the rail by a fifth and puts its drag strip beside the frame", () => {
  const widths: string[] = [];
  base.walkRules((rule) => {
    if (
      !rule.selectors.some(
        (selector) => selector.replace(/\s+/g, " ") === ".workspace-sidebar",
      )
    )
      return;
    rule.walkDecls("--workspace-rail-width", (decl) => {
      widths.push(decl.value);
    });
  });
  
  expect(widths).toEqual(expect.arrayContaining(["302px", "269px", "58px"]));
  const strip = declarations(".workspace-rail-resizer");
  expect(strip["cursor"]).toBe("col-resize");
  expect(strip["flex"]).toBe("0 0 4px");
  
  expect(declarations(".workspace-sidebar__inner")["padding"]).toBe(
    "12px 8px 10px",
  );
});

it("swaps the status dot for the row menu in the same slot", () => {
  expect(topLevelDeclarations(".session-list-delete")["pointer-events"]).toBe(
    "none",
  );
  expect(
    declarations(".session-list-item:hover .session-list-delete")[
      "pointer-events"
    ],
  ).toBe("auto");
  expect(
    declarations(".session-list-item:focus-within .session-list-delete")[
      "pointer-events"
    ],
  ).toBe("auto");
  expect(
    declarations(
      ".session-list-item:is(:hover, :focus-within) > .session-list-status",
    )["opacity"],
  ).toBe("0");
  
  
  expect(
    declarations(".workspace-sidebar__sessions .session-list-select")["padding"],
  ).toBe("5px 22px 5px 5px");
});

it("reads the rail rows two ways, driven by the display-mode switch", () => {
  
  const compact = declarations(".workspace-sidebar__sessions .session-list-select");
  expect(compact["grid-template-rows"]).toBe("18px");

  
  const preview = declarations(
    ".workspace-sidebar__sessions .session-list-item:not(.session-list-item--title-only):not(.session-list-item--child) .session-list-select",
  );
  expect(preview["grid-template-rows"]).toBe("18px 15px");
  expect(preview["min-height"]).toBe("46px");
});

it("keeps the fork chip's disclosure reachable in the rail", () => {
  
  
  expect(
    declarations(
      ".workspace-sidebar__sessions .session-list-item--fork-parent > .session-list-expand",
    )["display"],
  ).toBe("inline-flex");
});

it("shows the preview line only in the preview read", () => {
  
  expect(
    declarations(".workspace-sidebar__sessions .session-list-preview-reveal")[
      "display"
    ],
  ).toBe("none");

  const revealed = declarations(
    ".workspace-sidebar__sessions .session-list-item:not(.session-list-item--title-only) .session-list-preview-reveal",
  );
  expect(revealed["display"]).toBe("block");
  expect(revealed["grid-row"]).toBe("2");
  expect(
    declarations(".workspace-sidebar__sessions .session-list-preview")[
      "line-height"
    ],
  ).toBe("15px");
});


it("keeps one scrolling index, a content-tall workspace list and the Flow Bot seat", () => {
  
  expect(declarations(".workspace-sidebar__inner")["overflow"]).toBe("hidden");
  
  const index = declarations(".workspace-sidebar__scroll");
  expect(index["overflow-y"]).toBe("auto");
  expect(index["min-height"]).toBe("0");

  
  const seat = declarations(".workspace-sidebar__footer");
  expect(seat["flex"]).toBe("0 0 auto");
  expect(seat["max-height"]).toBeDefined();
  expect(seat["overflow-y"]).toBeUndefined();

  
  
  
  
  const list = declarations(".workspace-sidebar__list");
  expect(list["overflow-y"]).toBeUndefined();
  expect(list["flex"]).toBe("1 0 auto");
  const node = declarations(".workspace-sidebar__project-node");
  expect(node["flex"]).toBe("0 0 auto");
  expect(node["min-height"]).toBeUndefined();
  expect(
    declarations(
      ".workspace-sidebar__list > .workspace-sidebar__project-node:last-child",
    )["flex"],
  ).toBe("1 0 auto");
  expect(
    declarations(
      ".workspace-sidebar__project-node:last-child .workspace-sidebar__branch",
    )["flex"],
  ).toBe("1 0 auto");
  expect(
    declarations(".workspace-sidebar__project-node:last-child .workspace-sidebar__sessions")[
      "flex"
    ],
  ).toBe("1 0 auto");
  expect(
    declarations(".workspace-sidebar__sessions .session-list-groups")["flex"],
  ).toBe("1 0 auto");

  
  
  const branch = declarations(".workspace-sidebar__sessions");
  expect(branch["overflow"]).toBeUndefined();
  expect(branch["max-height"]).toBeUndefined();
  expect(declarations(".session-list-window")["overflow-y"]).toBe("auto");
  expect(declarations(".session-list-window")["max-height"]).toBeUndefined();
  const stretchedWindow = declarations(
    ".workspace-sidebar__sessions .session-list-window",
  );
  expect(stretchedWindow["flex"]).toBe("1 1 auto");
  expect(stretchedWindow["min-height"]).toBe("0");
});

it("lets a collapsed level hand its room back and keeps the stretch while rows show", () => {
  
  
  
  
  const index = declarations(".workspace-sidebar__scroll");
  expect(index["flex"]).toBe("0 1 auto");
  expect(index["overflow-y"]).toBe("auto");
  expect(index["min-height"]).toBe("0");

  
  
  const level = declarations(
    ".workspace-sidebar__scroll > .workspace-sidebar__level",
  );
  expect(level["flex"]).toBe("0 0 auto");
  expect(level["display"]).toBe("flex");

  
  
  
  expect(rowsBoxDisplay({ hidden: true })).toBe("none");
  expect(rowsBoxDisplay({ hidden: false })).toBe("flex");

  
  
  
  const showingRows =
    ".workspace-sidebar__scroll:has(> .workspace-sidebar__level > div:not([hidden]))";
  expect(declarations(showingRows)["flex"]).toBe("1 1 auto");
  expect(
    declarations(`${showingRows} > .workspace-sidebar__level`)["flex"],
  ).toBe("1 0 auto");
});

it("keeps the row actions out of the reading until the row is hovered", () => {
  const slot = declarations(".workspace-sidebar__row-actions");
  expect(slot["opacity"]).toBe("0");
  expect(slot["pointer-events"]).toBe("none");

  
  for (const selector of [
    ".workspace-sidebar__row:hover .workspace-sidebar__row-actions",
    ".workspace-sidebar__row:focus-within .workspace-sidebar__row-actions",
    ".workspace-sidebar__row:has(.workspace-sidebar__more[data-open]) .workspace-sidebar__row-actions",
  ]) {
    const revealed = declarations(selector);
    expect(revealed["opacity"]).toBe("1");
    expect(revealed["pointer-events"]).toBe("auto");
  }
});

it("keeps the row's own action slot: the rail is the same list, not a preview", () => {
  
  expect(
    declarations(".workspace-sidebar__sessions .session-list-delete")["display"],
  ).toBeUndefined();
  expect(
    declarations(".workspace-sidebar__sessions .session-list-delete")["width"],
  ).toBe("20px");

  
  expect(
    declarations(".workspace-sidebar__sessions .session-list-item")[
      "--session-title-line-center"
    ],
  ).toBe("14px");
});

it("lets session titles outread the workspace label above them", () => {
  
  
  const label = declarations(".workspace-sidebar__workspace-name");
  const session = declarations(".workspace-sidebar__sessions .session-list-title");
  expect(parseFloat(session["font-size"])).toBeGreaterThan(
    parseFloat(label["font-size"]),
  );

  
  
  expect(session["line-height"]).toBe("18px");
  expect(
    declarations(".workspace-sidebar__sessions .session-list-select")[
      "grid-template-rows"
    ],
  ).toBe("18px");
});

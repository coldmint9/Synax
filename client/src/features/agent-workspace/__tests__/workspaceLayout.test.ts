import globalCss from "../../../index.css?raw";
import css from "../workPage.css?raw";
import { describe, expect, it } from "vitest";
import postcss from "postcss";

const stylesheet = postcss.parse(css);
function declaration(selector: string, property: string) {
  let value: string | undefined;
  stylesheet.walkRules((rule) => {
    if (rule.selector.replace(/\s+/g, " ").trim() !== selector) return;
    rule.walkDecls(property, (decl) => {
      value = decl.value;
    });
  });
  return value;
}

describe("workspace layout constraints", () => {
  it("keeps sidebar actions below the global toolbar without a second traffic-light inset", () => {
    expect(declaration(".work-page .session-list-titlebar-row", "min-height")).toBe("30px");
    expect(css).not.toContain("padding-left: 70px");
    expect(css).not.toContain(".workspace-island-slot--conversation");
  });

  it("does not reserve empty space between content-sized sidebar panels", () => {
    for (const selector of [
      ".workspace-dashboard--pinned .workspace-projects-pane",
      ":is(.work-page, .work-details-dialog) .workspace-dashboard--pinned > .bui-processes",
      '.workspace-dashboard--pinned > .work-runtime-details:has(> [data-open="true"])',
    ])
      expect(declaration(selector, "flex")).toBe("0 1 auto");
  });

  it("keeps no styles for the retired nested project card", () => {
    expect(css).not.toContain(".ws-project-card");
    expect(css).not.toContain(".ws-project-section");
    expect(css).not.toContain(".ws-project-repository");
  });

  it("keeps Git actions on one row and lets the branch absorb width changes", () => {
    expect(declaration(".ws-repo-head", "flex-wrap")).toBe("nowrap");
    expect(declaration(".ws-branch-trigger", "flex")).toBe("1 1 0");
    expect(declaration(".ws-branch-trigger", "min-width")).toBe("0");
    expect(declaration(".ws-repo-head > .ws-icon-button", "flex")).toBe(
      "0 0 auto",
    );
    expect(declaration(".ws-repo-head > .ws-repo-action", "white-space")).toBe(
      "nowrap",
    );
  });

  it("keeps branch controls flush left and centers their icon and label", () => {
    expect(declaration(".ws-branch-trigger", "justify-content")).toBe("flex-start");
    expect(declaration(".ws-branch-trigger", "text-align")).toBe("left");
    expect(declaration(".ws-branch-icon", "display")).toBe(
      "inline-flex",
    );
    expect(
      declaration(".ws-branch-icon", "align-items"),
    ).toBe("center");
    expect(declaration(".ws-branch-icon", "flex")).toBe(
      "0 0 auto",
    );
    expect(declaration(".ws-branch-icon", "overflow")).toBe(
      "visible",
    );
  });

  it("scrolls the branch list without shrinking wrapped branch rows", () => {
    const list = ".ws-branch-list";
    expect(declaration(list, "overflow-y")).toBe("auto");
    expect(declaration(list, "min-height")).toBe("0");
    expect(declaration(list, "max-height")).toBe("min(300px, 49vh)");
    expect(declaration(".ws-branch-option", "flex-shrink")).toBe("0");
  });

  it("does not reserve a retired standalone navigation rail", () => {
    expect(globalCss).not.toContain(".workspace-navigation-rail");
  });
});

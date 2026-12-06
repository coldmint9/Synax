import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { ActivityRowList } from "../ActivityRowList";







const rows = (count: number) =>
  Array.from({ length: count }, (_, index) => ({
    key: `row-${index}`,
    node: <div>row {index}</div>,
  }));

describe("ActivityRowList", () => {
  it("mounts every record of the chip", () => {
    const { container } = render(
      <ActivityRowList rows={rows(30)} animate={false} />,
    );
    expect(container.querySelectorAll(".session-process-row")).toHaveLength(30);
    expect(container.textContent).toContain("row 29");
  });

  it("reveals only the records appended to the tail", () => {
    const { container, rerender } = render(
      <ActivityRowList rows={rows(2)} animate rememberKey="round" />,
    );
    rerender(
      <ActivityRowList rows={rows(3)} animate rememberKey="round" />,
    );
    const revealed = [...container.querySelectorAll("[data-row-appended]")].map(
      (row) => row.getAttribute("data-row-key"),
    );
    expect(revealed).toEqual(["row-2"]);
  });
});

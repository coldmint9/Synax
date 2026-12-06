import { beforeEach, describe, expect, it } from "vitest";
import { act, renderHook } from "@testing-library/react";
import {
  clearRenderedSessionRows,
  reportRenderedSessionRows,
  resetRenderedSessionRows,
  useRenderedSessionRows,
} from "../renderedSessionRows";

beforeEach(() => {
  resetRenderedSessionRows();
});

describe("renderedSessionRows", () => {
  it("reports nothing until a branch paints rows", () => {
    const { result } = renderHook(() => useRenderedSessionRows());

    expect(result.current.reports).toBe(0);
    expect(result.current.ids.size).toBe(0);
  });

  it("unions the rows every branch paints", () => {
    const { result } = renderHook(() => useRenderedSessionRows());

    act(() => {
      reportRenderedSessionRows("rail:branch:a", ["s1", "s2"]);
      reportRenderedSessionRows("rail:branch:b", ["s3"]);
    });

    expect(result.current.reports).toBe(2);
    expect([...result.current.ids].sort()).toEqual(["s1", "s2", "s3"]);
  });

  it("drops a folded branch's rows but keeps the ones still on screen", () => {
    const { result } = renderHook(() => useRenderedSessionRows());
    act(() => {
      reportRenderedSessionRows("rail:branch:a", ["s1"]);
      reportRenderedSessionRows("rail:branch:b", ["s3"]);
    });

    act(() => clearRenderedSessionRows("rail:branch:a"));

    expect(result.current.reports).toBe(1);
    expect([...result.current.ids]).toEqual(["s3"]);
  });

  it("keeps the snapshot identity when a report repeats", () => {
    const { result } = renderHook(() => useRenderedSessionRows());
    act(() => reportRenderedSessionRows("rail:branch:a", ["s1"]));
    const first = result.current;

    act(() => reportRenderedSessionRows("rail:branch:a", ["s1"]));

    expect(result.current).toBe(first);
  });
});

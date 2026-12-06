import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";





const floating = vi.hoisted(() => ({
  isPositioned: false,
  x: 0,
  y: 0,
  onOpenChange: null as null | ((open: boolean) => void),
}));

vi.mock("@floating-ui/react", () => {
  const passthrough = <T,>(props: T) => props;
  return {
    autoUpdate: () => undefined,
    flip: () => ({}),
    offset: () => ({}),
    shift: () => ({}),
    useClick: () => ({}),
    useDismiss: () => ({}),
    useFloating: (options: { onOpenChange?: (open: boolean) => void }) => {
      floating.onOpenChange = options.onOpenChange ?? null;
      return {
        context: { placement: "top" },
        isPositioned: floating.isPositioned,
        x: floating.x,
        y: floating.y,
        refs: {
          floating: { current: null },
          reference: { current: null },
          setFloating: () => undefined,
          setReference: () => undefined,
        },
      };
    },
    useFocus: () => ({}),
    useHover: () => ({}),
    useInteractions: () => ({
      getFloatingProps: passthrough,
      getReferenceProps: <T,>(props: T) => ({
        ...props,
        onMouseEnter: () => floating.onOpenChange?.(true),
      }),
    }),
    useMergeRefs: () => () => undefined,
    useRole: () => ({}),
  };
});

const { Tooltip } = await import("./Tooltip");

function bubble(): HTMLElement | null {
  return document.querySelector(".ui-tooltip");
}

describe("tooltip positioning gate", () => {
  it("never paints the bubble before the positioning library reports coordinates", async () => {
    floating.isPositioned = false;
    floating.x = 0;
    floating.y = 0;
    const view = render(
      <Tooltip content="Run" delay={0}>
        <button type="button">Run</button>
      </Tooltip>,
    );
    fireEvent.mouseEnter(screen.getByRole("button", { name: "Run" }));
    
    const mounted = bubble();
    expect(mounted).not.toBeNull();
    expect(mounted).toHaveStyle({ visibility: "hidden" });
    expect(screen.queryByRole("tooltip")).not.toBeInTheDocument();

    floating.isPositioned = true;
    floating.x = 120;
    floating.y = 40;
    act(() => {
      view.rerender(
        <Tooltip content="Run" delay={0}>
          <button type="button">Run</button>
        </Tooltip>,
      );
    });
    await waitFor(() => expect(bubble()?.style.visibility).toBe(""));
    expect(bubble()?.style.translate).toBe("120px 40px");
  });
});

import { act, render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { useZoomPan } from "./useZoomPan";


function Harness({ wheelZoom = false }: { wheelZoom?: boolean }) {
  const { zoom, stageRef, stageProps } = useZoomPan({ wheelZoom });
  return (
    <div ref={stageRef} className="stage" {...stageProps}>
      <div
        className="content"
        data-zoom={zoom}
        style={{ width: 100 * zoom, height: 100 * zoom }}
      />
    </div>
  );
}


function rectOf(element: HTMLElement): DOMRect {
  const width = Number.parseFloat(element.style.width) || 100;
  return {
    x: 16,
    y: 16,
    left: 16,
    top: 16,
    right: 16 + width,
    bottom: 16 + width,
    width,
    height: width,
    toJSON: () => ({}),
  } as DOMRect;
}

function stageHarness(container: HTMLElement) {
  const stage = container.querySelector<HTMLElement>(".stage");
  const content = stage?.firstElementChild as HTMLElement;
  if (!stage || !content) throw new Error("harness did not render");
  content.getBoundingClientRect = () => rectOf(content);
  let scrollLeft = 0;
  let scrollTop = 0;
  Object.defineProperty(stage, "scrollLeft", {
    configurable: true,
    get: () => scrollLeft,
    set: (value: number) => {
      scrollLeft = value;
    },
  });
  Object.defineProperty(stage, "scrollTop", {
    configurable: true,
    get: () => scrollTop,
    set: (value: number) => {
      scrollTop = value;
    },
  });
  return { stage, content };
}

function wheel(
  stage: HTMLElement,
  deltaY: number,
  { clientX = 66, clientY = 66, ctrlKey = false } = {},
) {
  const event = new WheelEvent("wheel", {
    deltaY,
    bubbles: true,
    cancelable: true,
  });
  
  Object.defineProperties(event, {
    clientX: { value: clientX },
    clientY: { value: clientY },
    ctrlKey: { value: ctrlKey },
  });
  act(() => {
    stage.dispatchEvent(event);
  });
}

describe("useZoomPan", () => {
  it("zooms continuously around the pointer", () => {
    const { container } = render(<Harness wheelZoom />);
    const { stage, content } = stageHarness(container);

    wheel(stage, -100);

    expect(Number(content.dataset.zoom)).toBeCloseTo(1.2214, 3);
    expect(stage.scrollLeft).toBeCloseTo(11.07, 1);
  });

  it("leaves an unmodified wheel to the scroll area unless the stage opts in", () => {
    const { container } = render(<Harness />);
    const { stage, content } = stageHarness(container);

    wheel(stage, -100);
    expect(content.dataset.zoom).toBe("1");
    expect(stage.scrollLeft).toBe(0);

    
    wheel(stage, -100, { ctrlKey: true });
    expect(Number(content.dataset.zoom)).toBeCloseTo(1.2214, 3);
  });
});

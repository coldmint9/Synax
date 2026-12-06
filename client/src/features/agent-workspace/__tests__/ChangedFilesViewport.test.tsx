import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import {
  CHANGED_FILES_VISIBLE_ROWS,
  ChangedFilesViewport,
} from "../ChangedFilesViewport";

const ROW_HEIGHT = 30;

function renderRows(count: number) {
  return render(
    <ChangedFilesViewport ariaLabel="变更文件">
      {Array.from({ length: count }, (_, index) => (
        <div className="ws-row" key={index}>
          file-{index}
        </div>
      ))}
    </ChangedFilesViewport>,
  );
}

function mockMeasuredLayout(scrollHeight: number, clientHeight: number) {
  const rect = vi.spyOn(
    HTMLElement.prototype,
    "getBoundingClientRect",
  ).mockImplementation(function (this: HTMLElement) {
    const height = this.classList.contains("ws-row") ? ROW_HEIGHT : 0;
    return {
      height,
      width: 0,
      top: 0,
      left: 0,
      right: 0,
      bottom: height,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    } as DOMRect;
  });
  vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockReturnValue(
    scrollHeight,
  );
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(
    clientHeight,
  );
  return rect;
}


async function flushFrame() {
  await act(async () => {
    await new Promise<void>((resolve) =>
      requestAnimationFrame(() => resolve()),
    );
  });
}

function viewport(container: HTMLElement) {
  return {
    scroll: container.querySelector<HTMLElement>(".ws-changes-scroll")!,
    fade: container.querySelector<HTMLElement>(".ws-changes-fade")!,
  };
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("ChangedFilesViewport", () => {
  it("caps the scrollport at the visible row budget and shows the bottom fade", async () => {
    mockMeasuredLayout(ROW_HEIGHT * 12, ROW_HEIGHT * CHANGED_FILES_VISIBLE_ROWS);
    const { container } = renderRows(12);
    await flushFrame();
    const { scroll, fade } = viewport(container);

    expect(scroll.style.maxHeight).toBe(
      `${ROW_HEIGHT * CHANGED_FILES_VISIBLE_ROWS}px`,
    );
    expect(fade).toHaveAttribute("data-visible", "true");
  });

  it("defers layout measurement out of the commit phase", async () => {
    const rect = mockMeasuredLayout(
      ROW_HEIGHT * 12,
      ROW_HEIGHT * CHANGED_FILES_VISIBLE_ROWS,
    );
    const { container } = renderRows(12);

    expect(rect).not.toHaveBeenCalled();

    await flushFrame();

    const { scroll } = viewport(container);
    expect(rect).toHaveBeenCalled();
    expect(scroll.style.maxHeight).toBe(
      `${ROW_HEIGHT * CHANGED_FILES_VISIBLE_ROWS}px`,
    );
  });

  it("coalesces scroll bursts into one layout read per frame", async () => {
    const rect = mockMeasuredLayout(
      ROW_HEIGHT * 12,
      ROW_HEIGHT * CHANGED_FILES_VISIBLE_ROWS,
    );
    const { container } = renderRows(12);
    await flushFrame();
    const { scroll } = viewport(container);
    rect.mockClear();

    fireEvent.scroll(scroll, { target: { scrollTop: ROW_HEIGHT } });
    fireEvent.scroll(scroll, { target: { scrollTop: ROW_HEIGHT * 2 } });
    fireEvent.scroll(scroll, { target: { scrollTop: ROW_HEIGHT * 3 } });
    await flushFrame();

    expect(rect).toHaveBeenCalledTimes(1);
  });

  it("hides the fade once the list is scrolled to the end", async () => {
    mockMeasuredLayout(ROW_HEIGHT * 12, ROW_HEIGHT * CHANGED_FILES_VISIBLE_ROWS);
    const { container } = renderRows(12);
    await flushFrame();
    const { scroll, fade } = viewport(container);
    expect(fade).toHaveAttribute("data-visible", "true");

    fireEvent.scroll(scroll, { target: { scrollTop: ROW_HEIGHT * 4 } });
    await flushFrame();

    expect(fade).toHaveAttribute("data-visible", "false");
  });

  it("keeps the natural height and no fade when nothing overflows", async () => {
    mockMeasuredLayout(ROW_HEIGHT * 3, ROW_HEIGHT * CHANGED_FILES_VISIBLE_ROWS);
    const { container } = renderRows(3);
    await flushFrame();
    const { scroll, fade } = viewport(container);

    expect(scroll.style.maxHeight).toBe(
      `${ROW_HEIGHT * CHANGED_FILES_VISIBLE_ROWS}px`,
    );
    expect(fade).toHaveAttribute("data-visible", "false");
  });

  it("leaves layout untouched when rows cannot be measured", async () => {
    const { container } = renderRows(12);
    await flushFrame();
    const { scroll, fade } = viewport(container);

    expect(scroll.style.maxHeight).toBe("");
    expect(fade).toHaveAttribute("data-visible", "false");
  });
});

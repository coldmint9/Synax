import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { ActivityLiveLine } from "../ActivityLiveLine";

describe("the chip's live title", () => {
  it("replaces the title outright when the round moves on", () => {
    const { container, rerender } = render(<ActivityLiveLine text="Run the client suite" />);
    expect(container.textContent).toBe("Run the client suite");

    rerender(<ActivityLiveLine text="Type-check the client" />);

    
    expect(container.querySelectorAll(".session-process-line")).toHaveLength(1);
    expect(container.querySelector(".session-process-roll-line")).toBeNull();
    expect(container.textContent).toBe("Type-check the client");
  });

  it("keeps the line decorative: the trigger owns the accessible name", () => {
    const { container } = render(<ActivityLiveLine text="Run the client suite" />);
    expect(container.querySelector(".session-process-line")).toHaveAttribute("aria-hidden", "true");
  });
});

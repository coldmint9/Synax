import { render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  useModalBackdropMotion,
  useModalPanelMotion,
  type ModalPanelEntrance,
} from "./ModalMotion";

function Probe({ entrance, closing = false }: { entrance: ModalPanelEntrance; closing?: boolean }) {
  const { initial, animate } = useModalPanelMotion(closing, entrance);
  return (
    <output data-testid="probe">{JSON.stringify({ initial, animate })}</output>
  );
}

function BackdropProbe({ closing }: { closing: boolean }) {
  const { animate } = useModalBackdropMotion(closing);
  return <output data-testid="backdrop-probe">{JSON.stringify(animate)}</output>;
}

function readProbe(): Record<string, unknown> {
  return JSON.parse(screen.getByTestId("probe").textContent ?? "{}");
}

describe("useModalPanelMotion", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("settles instantly in tests so panels are visible synchronously", () => {
    render(<Probe entrance="fade" />);

    expect(readProbe()).toEqual({ initial: false, animate: { opacity: 1 } });
  });

  
  it("fades a surface in without the dialog flip", () => {
    vi.stubEnv("MODE", "development");
    render(<Probe entrance="fade" />);
    const { initial, animate } = readProbe();

    expect(initial).toEqual({ opacity: 0 });
    expect(animate).toMatchObject({ opacity: 1 });
    expect(JSON.stringify({ initial, animate })).not.toContain("rotateX");
    expect(JSON.stringify({ initial, animate })).not.toContain("blur");
  });

  it("fades a surface out on close", () => {
    vi.stubEnv("MODE", "development");
    render(<Probe entrance="fade" closing />);

    expect(readProbe().animate).toMatchObject({ opacity: 0 });
  });

  it("keeps the dialog flip for dialog panels", () => {
    vi.stubEnv("MODE", "development");
    render(<Probe entrance="tip" />);

    expect(readProbe()).toMatchObject({
      initial: { transform: expect.stringContaining("rotateX(-20deg)") },
    });
  });

  it("exits a dialog panel from its settled upright state", () => {
    vi.stubEnv("MODE", "development");
    render(<Probe entrance="tip" closing />);
    const { animate } = readProbe() as {
      animate: { opacity: number; transform: string[] };
    };

    expect(animate.opacity).toBe(0);
    expect(animate.transform).toHaveLength(2);
    expect(animate.transform[0]).toBe("perspective(500px) rotateX(0deg) scale(1)");
    expect(animate.transform[1]).toContain("rotateX(-20deg)");
  });
});

describe("useModalBackdropMotion", () => {
  it("keeps the backdrop opaque while open and fades it out on close", () => {
    const view = render(<BackdropProbe closing={false} />);
    expect(JSON.parse(screen.getByTestId("backdrop-probe").textContent ?? "{}")).toMatchObject({ opacity: 1 });

    view.rerender(<BackdropProbe closing />);
    expect(JSON.parse(screen.getByTestId("backdrop-probe").textContent ?? "{}")).toMatchObject({ opacity: 0 });
  });
});

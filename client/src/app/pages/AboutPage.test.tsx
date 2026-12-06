import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import AboutPage from "./AboutPage";
import { version } from "../../../package.json";
import { RuntimeSkeleton } from "../../features/runtime/RuntimeSkeleton";

describe("Synax product identity", () => {
  it("shows the build version and credits the upstream project", () => {
    const { container } = render(<AboutPage />);
    expect(screen.getByText("Synax")).toBeInTheDocument();
    expect(screen.getByText(version)).toBeInTheDocument();
    expect(screen.getByText("Licensed from coldmint9's Synax open-source project")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Synax upstream repository" })).toHaveAttribute(
      "href", "https://github.com/coldmint9/Synax",
    );
    expect(screen.getByText(/Copyright \(c\) 2026 Synax contributors/)).toBeInTheDocument();
    expect(screen.queryByText(/SQLite|Drizzle|Vercel AI SDK/)).toBeNull();
    expect(screen.getByText("RocksDB")).toBeInTheDocument();
    expect(container.querySelector("img")).toHaveAttribute("src", "/synax-icon.svg");
    expect(screen.queryByText("S", { exact: true })).toBeNull();
  });

  it("names the loading workspace without exposing decorative skeleton elements", () => {
    render(<RuntimeSkeleton />);
    expect(screen.getByRole("main", { name: "Synax" })).toHaveAttribute("aria-busy", "true");
  });
});

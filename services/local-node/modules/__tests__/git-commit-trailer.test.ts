import { describe, expect, it } from "vitest";
import {
  appendSynaxCoAuthorTrailer,
  SYNAX_CO_AUTHOR_TRAILER,
} from "../git-commit-trailer.js";

describe("appendSynaxCoAuthorTrailer", () => {
  it("adds the trailer as the final paragraph after a subject and body", () => {
    expect(appendSynaxCoAuthorTrailer("feat: add flow\n\nDetails here")).toBe(
      "feat: add flow\n\nDetails here\n\nCo-authored-by: synax-harness",
    );
  });

  it("separates the trailer from a single-line subject with one blank line", () => {
    expect(appendSynaxCoAuthorTrailer("fix: guard empty commit")).toBe(
      "fix: guard empty commit\n\nCo-authored-by: synax-harness",
    );
  });

  it.each([
    ["exact", `feat: x\n\n${SYNAX_CO_AUTHOR_TRAILER}`],
    ["lowercase key", "feat: x\n\nco-authored-by: synax-harness"],
    ["padded", "feat: x\n\n  Co-authored-by:   synax-harness  "],
  ])("keeps a message that already carries the trailer (%s)", (_label, message) => {
    expect(appendSynaxCoAuthorTrailer(message)).toBe(message.trimEnd());
  });

  it("keeps the trailer after other trailers instead of inserting mid-block", () => {
    expect(
      appendSynaxCoAuthorTrailer("feat: x\n\nReviewed-by: Someone <a@b.c>"),
    ).toBe(
      "feat: x\n\nReviewed-by: Someone <a@b.c>\n\nCo-authored-by: synax-harness",
    );
  });

  it("returns only the trailer for blank input", () => {
    expect(appendSynaxCoAuthorTrailer("  \n ")).toBe(
      "Co-authored-by: synax-harness",
    );
  });
});

import { describe, expect, it } from "vitest";
import * as z from "zod/v4";
import { parseInput } from "./provider-utils.js";

describe("parseInput", () => {
  const schema = z.object({ query: z.string() }).strict();

  it("strips actionTitle before a strict schema validates", () => {
    const parsed = parseInput(schema, { actionTitle: "Search docs", query: "synax" });
    expect(parsed).toEqual({ ok: true, value: { query: "synax" } });
  });

  it("still rejects genuinely unknown keys", () => {
    const parsed = parseInput(schema, { query: "synax", extra: true });
    expect(parsed.ok).toBe(false);
    if (parsed.ok) throw new Error("unreachable");
    expect(parsed.output.isError).toBe(true);
  });
});

import { describe, expect, it } from "vitest";
import { attachActionTitleSchema, omitActionTitle, withActionTitleSchema } from "../tool-action-title.js";

describe("model-facing action titles", () => {
  it("requires actionTitle without dropping existing fields", () => {
    const projected = withActionTitleSchema({
      type: "object",
      properties: { command: { type: "string" } },
      required: ["command"],
    });
    expect(projected.required).toEqual(["actionTitle", "command"]);
    expect(projected.properties).toMatchObject({
      actionTitle: { type: "string", maxLength: 80 },
      command: { type: "string" },
    });
    expect(withActionTitleSchema(projected)).toEqual(projected);
  });

  it("projects a bare object schema and leaves non-objects alone after wrapping", () => {
    const projected = withActionTitleSchema({ type: "object" });
    expect(projected.required).toEqual(["actionTitle"]);
    expect((projected.properties as { actionTitle?: unknown }).actionTitle).toMatchObject({
      type: "string",
      minLength: 1,
    });
    
    
    const description = (projected.properties as { actionTitle?: { description?: string } })
      .actionTitle?.description;
    expect(description).toContain("session's output language");
    expect(description).toContain("English only when that is the session language");
    expect(description).not.toContain("Always write it in English");
    expect(withActionTitleSchema(undefined).type).toBe("object");
  });

  it("unwraps a promised schema", async () => {
    const projected = await attachActionTitleSchema(
      Promise.resolve({ type: "object", properties: { path: { type: "string" } } }),
    );
    expect(projected.required).toEqual(["actionTitle"]);
    expect(projected.properties).toMatchObject({ path: { type: "string" } });
  });
});

  it("omits actionTitle for execution schemas without mutating the original", () => {
    const input = { actionTitle: "Read fixture", path: "readme.txt" };
    expect(omitActionTitle(input)).toEqual({ path: "readme.txt" });
    expect(input).toEqual({ actionTitle: "Read fixture", path: "readme.txt" });
    const plain = { path: "readme.txt" };
    expect(omitActionTitle(plain)).toBe(plain);
    expect(omitActionTitle("x")).toBe("x");
    expect(omitActionTitle(null)).toBeNull();
  });


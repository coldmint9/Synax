import * as z from "zod/v4";
import { describe, expect, it } from "vitest";
import { buildLoopToolSet } from "../loop-ai-tools.js";
import { capabilityContract } from "../native-capabilities/disclosure.js";
import { asSchema } from "../../../infrastructure/llm-runtime/tool-schema.js";
import { systemPromptSignature, type SystemPromptInputs } from "../system-prompt-freeze.js";
import { nearestMcpToolIds } from "../mcp-neighbors.js";
import { renderFrozenMcpDirectory } from "../native-capabilities/directory.js";
import { stripJsonSchemaDefaults, wireToolDescription } from "../wire-description.js";
import { measurePromptAttribution } from "../prompt-attribution.js";
import type { RegisteredTool } from "../contracts.js";

function tool(index: number): RegisteredTool {
  return {
    id: `mcp.fixture.read_${index}`,
    label: `Read ${index}`,
    category: "mcp",
    mutability: "read",
    resumeBehavior: "none",
    description: `Read fixture ${index} with a path, filter and output limit. Return the matching records.`,
    progressiveDetails: "Include full-page images and retry failed pages.",
    inputSchema: z.object({
      path: z.string(),
      filter: z.string().default("all").optional(),
    }),
    execute: () => ({ result: { ok: true }, displaySummary: "ok", artifacts: [] }),
  };
}

describe("wire surface", () => {
  it("does not join progressiveDetails back into the declared description", () => {
    const definition = tool(0);
    const { tools } = buildLoopToolSet([definition]);
    const [modelTool] = Object.values(tools);
    expect(modelTool.description).toBe(wireToolDescription(definition.description));
    expect(modelTool.description).not.toContain("full-page images");
    const contract = capabilityContract(definition, false);
    expect(contract.description).toBe(wireToolDescription(definition.description));
    expect(contract.description).not.toContain("full-page images");
  });

  it("strips JSON Schema defaults from the model payload but keeps them in Zod", () => {
    const definition = tool(0);
    const schema = asSchema(definition.inputSchema).jsonSchema as Record<string, unknown>;
    const properties = schema.properties as Record<string, Record<string, unknown>>;
    expect(properties.filter.default).toBeUndefined();
    expect(definition.inputSchema!.parse({ path: "a.txt" })).toEqual({ path: "a.txt", filter: "all" });
    expect(stripJsonSchemaDefaults({ type: "string", default: "x" })).toEqual({ type: "string" });
  });
});

describe("freeze identity", () => {
  const base = (): SystemPromptInputs => ({
    profileId: "synax",
    locale: "zh",
    permissionTier: "unrestricted",
    permissionRules: [],
    availableToolIds: ["file.read", "mcp.invoke"],
    sections: {
      skills: "index",
      playbookGuide: "optional workflow entry",
      capabilities: "directory",
    },
  });

  it("keeps the freeze signature stable when skill bodies stay out of the key", () => {
    expect(systemPromptSignature(base())).toBe(systemPromptSignature(base()));
  });
});

describe("helpers", () => {

  it("packs a frozen directory without frequency ranking and measures tokens", () => {
    const tools = [0, 1, 2].map((index) => tool(index));
    const directory = renderFrozenMcpDirectory(tools, 2_000);
    expect(directory.ids).toEqual(tools.map((item) => item.id).sort());
    expect(directory.text).toContain("mcp.fixture");
    expect(nearestMcpToolIds("mcp.fixture.read_99", directory.ids)[0]).toMatch(/^mcp\.fixture\.read_/);
    const attribution = measurePromptAttribution({ a: "hello", b: "" });
    expect(attribution.tokens.a).toBeGreaterThan(0);
    expect(attribution.tokens.b).toBe(0);
    expect(attribution.totalTokens).toBe(attribution.tokens.a);
  });
});







const SENTENCE_END = /[.!?。！？](\s|$)/u;


export function wireToolDescription(description?: string | null): string {
  const head = (description ?? "").replace(/\s+/g, " ").trim();
  if (!head) return "";
  const end = head.search(SENTENCE_END);
  return (end >= 0 ? head.slice(0, end + 1) : head).trim();
}








export function stripJsonSchemaDefaults(schema: unknown, inPropertyMap = false): unknown {
  if (Array.isArray(schema)) return schema.map((item) => stripJsonSchemaDefaults(item));
  if (!schema || typeof schema !== "object") return schema;
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(schema as Record<string, unknown>)) {
    if (!inPropertyMap && key === "default") continue;
    const childIsMap =
      key === "properties" ||
      key === "patternProperties" ||
      key === "$defs" ||
      key === "defs" ||
      key === "definitions";
    out[key] = stripJsonSchemaDefaults(value, childIsMap);
  }
  return out;
}

import type { JsonSchema } from "./contracts.js";


export const ACTION_TITLE_KEY = "actionTitle";

export const ACTION_TITLE_MAX_CHARS = 80;

export const ACTION_TITLE_SCHEMA: JsonSchema = {
  type: "string",
  minLength: 1,
  maxLength: ACTION_TITLE_MAX_CHARS,
  description:
    "Very short phrase naming what this call does, shown to the user. " +
    "Write it in the session's output language — the language the language directive names — " +
    "so it matches what the user reads; English only when that is the session language. " +
    "Do not start with a verb or end with a period.",
};








export function withActionTitleSchema(schema: JsonSchema | null | undefined): JsonSchema {
  const base: JsonSchema =
    schema && typeof schema === "object" && !Array.isArray(schema)
      ? { ...schema }
      : { type: "object" };
  if (base.type == null) base.type = "object";
  const properties =
    base.properties && typeof base.properties === "object" && !Array.isArray(base.properties)
      ? { ...(base.properties as JsonSchema) }
      : {};
  if (!properties[ACTION_TITLE_KEY]) properties[ACTION_TITLE_KEY] = ACTION_TITLE_SCHEMA;
  const required = Array.isArray(base.required)
    ? base.required.filter((item): item is string => typeof item === "string")
    : [];
  if (!required.includes(ACTION_TITLE_KEY)) required.unshift(ACTION_TITLE_KEY);
  return { ...base, properties, required };
}

export function attachActionTitleSchema(
  schema: JsonSchema | PromiseLike<JsonSchema>,
): JsonSchema | Promise<JsonSchema> {
  if (schema && typeof (schema as PromiseLike<JsonSchema>).then === "function") {
    return Promise.resolve(schema).then((value) => withActionTitleSchema(value));
  }
  return withActionTitleSchema(schema as JsonSchema);
}








export function omitActionTitle(input: unknown): unknown {
  if (!input || typeof input !== "object" || Array.isArray(input)) return input;
  if (!Object.prototype.hasOwnProperty.call(input, ACTION_TITLE_KEY)) return input;
  const { [ACTION_TITLE_KEY]: _title, ...rest } = input as Record<string, unknown>;
  return rest;
}











import * as z from "zod/v4";
import type {
  ToolProviderContext,
  ToolProviderOutput,
} from "../../protocol.js";
import { omitActionTitle } from "../../../local-node/infrastructure/llm-runtime/tool-action-title.js";

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}


export function abortError(context: Pick<ToolProviderContext, "signal">): Error {
  const reason = context.signal.reason;
  return reason instanceof Error
    ? reason
    : new Error("tool call was cancelled");
}

export function isRecord(
  value: unknown,
): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function success(result: unknown): ToolProviderOutput {
  return { result };
}

export function failure(
  message: string,
  details?: Record<string, unknown>,
): ToolProviderOutput {
  return { result: { error: message, ...details }, isError: true };
}






export async function withTimeout<T>(
  task: Promise<T>,
  ms: number,
  label: string,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      task,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () =>
            reject(
              new Error(`${label} timed out after ${Math.round(ms / 1000)}s.`),
            ),
          ms,
        );
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}







export async function abortable<T>(
  work: Promise<T>,
  context: Pick<ToolProviderContext, "signal">,
  onAbort?: () => unknown,
): Promise<T> {
  if (context.signal.aborted) {
    await Promise.resolve(onAbort?.()).catch(() => undefined);
    throw abortError(context);
  }
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const finish = (fn: () => void): void => {
      if (settled) return;
      settled = true;
      context.signal.removeEventListener("abort", handleAbort);
      fn();
    };
    const handleAbort = (): void => {
      if (settled) return;
      settled = true;
      context.signal.removeEventListener("abort", handleAbort);
      Promise.resolve()
        .then(() => onAbort?.())
        .catch(() => undefined)
        .finally(() => reject(abortError(context)));
    };
    context.signal.addEventListener("abort", handleAbort, { once: true });
    work.then(
      (value) => finish(() => resolve(value)),
      (error) => finish(() => reject(error)),
    );
  });
}

export type ParsedInput<T> =
  | { ok: true; value: T }
  | { ok: false; output: ToolProviderOutput };


export function parseInput<T>(
  schema: z.ZodType<T>,
  input: unknown,
): ParsedInput<T> {
  const result = schema.safeParse(omitActionTitle(input));
  if (result.success) return { ok: true, value: result.data };
  const message = result.error.issues
    .map((issue) => {
      const path = issue.path.length > 0 ? issue.path.join(".") : "input";
      return `${path}: ${issue.message}`;
    })
    .join("; ");
  return { ok: false, output: failure(`Invalid input: ${message}`) };
}


export function jsonSchemaOf(schema: z.ZodType): Record<string, unknown> {
  const json = z.toJSONSchema(schema, {
    io: "input",
    unrepresentable: "any",
  }) as Record<string, unknown>;
  delete json.$schema;
  return json;
}

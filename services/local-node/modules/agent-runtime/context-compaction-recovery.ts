import { toRuntimeError } from "./runtime-errors.js";


const RESOURCE_MISS = /^Agent runtime resource not found:/i;











export function healsCompactionBoundaryMiss(error: unknown, boundedByCompaction: boolean): boolean {
  if (!boundedByCompaction) return false;
  const runtimeError = toRuntimeError(error);
  return runtimeError.code === "NOT_FOUND" && RESOURCE_MISS.test(runtimeError.message);
}


export const COMPACTION_HEAL_SUMMARY =
  "Context was compacted while this step still cited an earlier record. The session continues automatically from its Work checkpoint.";

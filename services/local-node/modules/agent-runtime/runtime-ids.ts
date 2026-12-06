import { randomUUID } from "node:crypto";

export function nowIso(date = new Date()): string {
  return date.toISOString();
}


export function makeRuntimeId(prefix: string): string {
  return `${prefix}_${randomUUID().replaceAll("-", "")}`;
}


export function resetRuntimeIdsForTests(): void {}

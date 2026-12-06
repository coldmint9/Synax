import type { TurnReference } from "../../../adapters/transport/agentRuntime";


export interface SlashQuery {
  
  start: number;
  end: number;
  reference?: TurnReference["kind"];
  search: string;
}


const REFERENCE_QUERY = /^\/(file|skill|mcp|subagent)\s+([^\n]*)$/u;


const COMMAND_QUERY = /^\/([^\n]*)$/u;







export function findSlashQuery(
  value: string,
  cursor: number,
): SlashQuery | null {
  if (!value.startsWith("/")) return null;
  const before = value.slice(0, cursor);
  const reference = REFERENCE_QUERY.exec(before);
  if (reference)
    return {
      start: 0,
      end: cursor,
      reference: reference[1] as TurnReference["kind"],
      search: reference[2],
    };
  const command = COMMAND_QUERY.exec(before);
  return command ? { start: 0, end: cursor, search: command[1] } : null;
}

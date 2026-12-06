import { splitBashCommands } from "./tools/bash-command-policy.js";










const MAX_TASK_TITLE_CHARS = 64;
const DIRECTORY_COMMANDS = new Set(["cd", "pushd"]);
const WRAPPER_COMMANDS = new Set(["env", "cross-env", "cross-env-shell"]);
const ENV_ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;

function truncate(title: string): string {
  const chars = Array.from(title);
  if (chars.length <= MAX_TASK_TITLE_CHARS) return title;
  return `${chars.slice(0, MAX_TASK_TITLE_CHARS - 1).join("")}…`;
}


function commandName(token: string): string {
  const slash = token.lastIndexOf("/");
  return slash >= 0 ? token.substring(slash + 1) : token;
}

export function backgroundTaskTitle(command: string): string {
  for (const segment of splitBashCommands(command)) {
    const tokens = segment.trim().split(/\s+/).filter(Boolean);
    let index = 0;
    while (index < tokens.length && ENV_ASSIGNMENT.test(tokens[index])) index++;
    while (index < tokens.length && WRAPPER_COMMANDS.has(commandName(tokens[index]))) {
      index++;
      while (
        index < tokens.length &&
        (ENV_ASSIGNMENT.test(tokens[index]) || tokens[index].startsWith("-"))
      )
        index++;
    }
    if (index >= tokens.length) continue;
    
    if (DIRECTORY_COMMANDS.has(commandName(tokens[index]))) continue;
    const title = tokens.slice(index).join(" ").replace(/\s+/g, " ").trim();
    if (title) return truncate(title);
  }
  const fallback = command.replace(/\s+/g, " ").trim();
  return fallback ? truncate(fallback) : "background task";
}

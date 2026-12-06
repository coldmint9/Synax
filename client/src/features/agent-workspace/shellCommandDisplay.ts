





















const LEADING_DIRECTORY_STEP =
  /^\s*cd\s+(?:"([^"]*)"|'([^']*)'|([^\s;&|<>()]+))\s*(?:&&|;|\r?\n)/;


const MAX_STEPS = 4;

function isAbsoluteDirectory(directory: string): boolean {
  return (
    directory.startsWith("/") ||
    directory === "~" ||
    directory.startsWith("~/")
  );
}


function afterStep(rest: string): string {
  return rest.replace(/^\s*/, "").replace(/^\\[ \t]*\r?\n\s*/, "");
}









export function shellCommandDisplay(command: string): string {
  let visible = command;
  for (let step = 0; step < MAX_STEPS; step += 1) {
    const match = LEADING_DIRECTORY_STEP.exec(visible);
    if (!match) break;
    const target = match[1] ?? match[2] ?? match[3] ?? "";
    if (!isAbsoluteDirectory(target)) break;
    const rest = afterStep(visible.slice(match[0].length));
    
    if (!rest) break;
    visible = rest;
  }
  return visible;
}

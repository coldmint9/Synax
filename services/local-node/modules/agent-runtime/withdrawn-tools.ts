







const WITHDRAWN_DEFAULT: ReadonlySet<string> = new Set();

let withdrawn: ReadonlySet<string> = WITHDRAWN_DEFAULT;

export function isToolWithdrawn(toolId: string): boolean {
  return withdrawn.has(toolId);
}

export function withdrawnToolMessage(toolId: string): string {
  return `Tool ${toolId} is temporarily disabled in this build.`;
}





export function openWithdrawnToolsForTests(): void {
  withdrawn = new Set();
}


export function resetWithdrawnToolsForTests(): void {
  withdrawn = WITHDRAWN_DEFAULT;
}

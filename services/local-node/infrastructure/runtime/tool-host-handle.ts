







export interface ToolHostHandle {
  readonly socketPath: string
  readonly token: string
}

let active: ToolHostHandle | null = null

export function setActiveToolHost(handle: ToolHostHandle | null): void {
  active = handle
}

export function activeToolHost(): ToolHostHandle | null {
  return active
}

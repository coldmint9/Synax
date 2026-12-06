




type ParentPortEvent = { data: unknown };
const parentPort = (
  process as typeof process & {
    parentPort?: {
      postMessage(message: unknown): void;
      on(event: "message", listener: (event: ParentPortEvent) => void): void;
    };
  }
).parentPort;

export function parentChannelAvailable(): boolean {
  return Boolean(parentPort) || typeof process.send === "function";
}

export function onParentMessage(handler: (message: unknown) => void): void {
  process.on("message", handler);
  parentPort?.on("message", (event) => handler(event.data));
}


export function postParentMessage(message: unknown): boolean {
  if (parentPort) {
    try {
      parentPort.postMessage(message);
      return true;
    } catch {
      return false;
    }
  }
  if (typeof process.send !== "function" || !process.connected) return false;
  try {
    process.send(message);
    return true;
  } catch {
    return false;
  }
}

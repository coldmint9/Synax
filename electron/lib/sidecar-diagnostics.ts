import { appendFileSync, createWriteStream, mkdirSync, statSync, type WriteStream } from "node:fs";
import path from "node:path";


const MAX_STDERR_BYTES = 8 * 1024 * 1024;
const STDERR_FILE_PREFIX = "server-stderr-";

function localDay(date = new Date()): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function describe(detail: Record<string, unknown>): string {
  try {
    return JSON.stringify(detail);
  } catch {
    return "{}";
  }
}

export interface SidecarDiagnostics {
  
  record(event: string, detail?: Record<string, unknown>): void;
  
  attachStderr(stream: { on: (event: "data", listener: (chunk: Buffer) => void) => unknown } | null | undefined): void;
  close(): void;
}








export function createSidecarDiagnostics(logDir: string, maxBytes = MAX_STDERR_BYTES): SidecarDiagnostics {
  let ready = false;
  let stream: WriteStream | null = null;
  let streamDay = "";
  let writtenBytes = 0;
  let truncated = false;

  const ensureDir = (): boolean => {
    if (ready) return true;
    try {
      mkdirSync(logDir, { recursive: true });
      ready = true;
      return true;
    } catch {
      return false;
    }
  };

  const filePath = (day = localDay()): string => path.join(logDir, `${STDERR_FILE_PREFIX}${day}.log`);

  const record = (event: string, detail: Record<string, unknown> = {}): void => {
    if (!ensureDir()) return;
    const line = `${new Date().toISOString()} ${event} ${describe(detail)}\n`;
    try {
      appendFileSync(filePath(), line, { mode: 0o600 });
    } catch {
      
    }
  };

  const openStream = (): WriteStream | null => {
    if (!ensureDir()) return null;
    const day = localDay();
    if (stream && streamDay === day) return stream;
    stream?.end();
    const target = filePath(day);
    try {
      writtenBytes = statSync(target).size;
    } catch {
      writtenBytes = 0;
    }
    truncated = false;
    streamDay = day;
    stream = createWriteStream(target, { flags: "a", mode: 0o600 });
    stream.on("error", () => { stream = null; });
    return stream;
  };

  return {
    record,
    attachStderr(incoming) {
      if (!incoming) return;
      incoming.on("data", (chunk: Buffer) => {
        if (truncated) return;
        const target = openStream();
        if (!target) return;
        if (writtenBytes + chunk.length > maxBytes) {
          truncated = true;
          const notice = `\n[sidecar-diagnostics] stderr truncated at ${maxBytes} bytes\n`;
          target.write(notice);
          record("stderr.truncated", { maxBytes, day: streamDay });
          return;
        }
        writtenBytes += chunk.length;
        target.write(chunk);
      });
    },
    close() {
      stream?.end();
      stream = null;
      streamDay = "";
    },
  };
}

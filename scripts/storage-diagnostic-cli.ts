interface StorageFlag {
  flag: string;
  raw: string;
  value: () => string;
}

export function readStorageFlags(argv: readonly string[], handlers: Record<string, (arg: StorageFlag) => void>): void {
  for (let index = 0; index < argv.length; index += 1) {
    const raw = argv[index] ?? '';
    const split = raw.indexOf('=');
    const flag = split >= 0 ? raw.slice(0, split) : raw;
    if (!Object.hasOwn(handlers, flag)) throw new Error(`Unknown argument "${raw}". Use --help.`);
    let inline = split >= 0 ? raw.slice(split + 1) : undefined;
    handlers[flag]({
      flag,
      raw,
      value: () => {
        if (inline !== undefined) return inline;
        const next = argv[index + 1];
        if (next === undefined) throw new Error(`${flag} requires a value.`);
        index += 1;
        inline = next;
        return next;
      },
    });
  }
}

export function positiveInteger(value: string, flag: string): number {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0) throw new Error(`${flag} expects a positive integer, received "${value}".`);
  return parsed;
}

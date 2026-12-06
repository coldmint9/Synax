const byteUnits = ['B', 'KiB', 'MiB', 'GiB', 'TiB'];

export function formatBytes(bytes: number, maxUnit: 'GiB' | 'TiB' = 'TiB'): string {
  let value = bytes;
  let unit = 0;
  const finalUnit = byteUnits.indexOf(maxUnit);
  while (value >= 1024 && unit < finalUnit) {
    value /= 1024;
    unit += 1;
  }
  return `${value >= 100 || unit === 0 ? Math.round(value) : value.toFixed(2)} ${byteUnits[unit]}`;
}

export function formatCount(value: number): string {
  return value.toLocaleString('en-US');
}

export function formatPercent(value: number): string {
  return `${(value * 100).toFixed(1)}%`;
}

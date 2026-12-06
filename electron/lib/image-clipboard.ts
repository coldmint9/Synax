







export const MAX_CLIPBOARD_IMAGE_BYTES = 32 * 1024 * 1024;

export function clipboardImageBuffer(value: unknown): Buffer | null {
  let bytes: ArrayBuffer | null = null;
  if (value instanceof ArrayBuffer) {
    bytes = value;
  } else if (ArrayBuffer.isView(value)) {
    bytes = value.buffer.slice(
      value.byteOffset,
      value.byteOffset + value.byteLength,
    ) as ArrayBuffer;
  }
  if (!bytes || bytes.byteLength === 0 || bytes.byteLength > MAX_CLIPBOARD_IMAGE_BYTES)
    return null;
  return Buffer.from(bytes);
}

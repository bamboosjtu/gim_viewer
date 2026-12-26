function isWholeBuffer(bytes: Uint8Array): bytes is Uint8Array<ArrayBuffer> {
  return (
    bytes.buffer instanceof ArrayBuffer &&
    bytes.byteOffset === 0 &&
    bytes.byteLength === bytes.buffer.byteLength
  );
}

/** Direct transfer requires exclusive ownership and an exact, detachable buffer. */
export function transferBytes(bytes: Uint8Array, owned: boolean): Uint8Array<ArrayBuffer> {
  return owned && isWholeBuffer(bytes) ? bytes : new Uint8Array(bytes);
}

/** Release only a complete, exclusively owned buffer. Borrowed slices keep
 * their original backing store and older runtimes fall back to collection. */
export function releaseOwnedBytes(bytes: Uint8Array): void {
  if (!isWholeBuffer(bytes)) return;
  const { buffer } = bytes;
  try {
    (buffer as ArrayBuffer & { transfer?: (length: number) => ArrayBuffer }).transfer?.(0);
  } catch {
    // Some native buffers cannot be detached.
  }
}

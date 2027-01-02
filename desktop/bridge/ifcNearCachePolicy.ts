export const IFC_NEAR_CACHE_LIMITS = {
  bytes: 256 * 1024 * 1024,
  entries: 4096,
  singleBytes: 64 * 1024 * 1024,
} as const;
export const isNearArtifactKey = (key: string): boolean =>
  /\|(?:near-templates-v[^|]+|properties)\|/.test(key);
/** Estimate retained payload without serializing typed arrays or counting shared buffers twice. */
export function estimateArtifactBytes(value: unknown): number {
  const seen = new WeakSet<object>(),
    pending: unknown[] = [value];
  let bytes = 0;
  while (pending.length) {
    const item = pending.pop();
    if (typeof item === 'string') {
      bytes += item.length * 2;
      continue;
    }
    if (typeof item === 'number') {
      bytes += 8;
      continue;
    }
    if (typeof item === 'boolean') {
      bytes += 4;
      continue;
    }
    if (!item || typeof item !== 'object' || seen.has(item)) continue;
    seen.add(item);
    if (ArrayBuffer.isView(item)) {
      pending.push(item.buffer);
      continue;
    }
    if (
      item instanceof ArrayBuffer ||
      (typeof SharedArrayBuffer !== 'undefined' && item instanceof SharedArrayBuffer)
    ) {
      bytes += item.byteLength;
      continue;
    }
    if (Array.isArray(item)) {
      bytes += 24;
      for (const child of item) pending.push(child);
      continue;
    }
    bytes += 32;
    for (const [key, child] of Object.entries(item)) {
      bytes += key.length * 2;
      pending.push(child);
    }
  }
  return bytes;
}

/** Prefer the tail of a write batch. A rejected replacement still needs
 * its old value removed from both the artifact store and the usage ledger. */
export function planNearArtifacts(unique: readonly { key: string; value: unknown }[]) {
  const near = unique
    .filter((row) => isNearArtifactKey(row.key))
    .map((row) => ({
      ...row,
      bytes: estimateArtifactBytes(row.value) + row.key.length * 2,
      admit: false,
    }));
  let remainingBytes: number = IFC_NEAR_CACHE_LIMITS.bytes;
  let remainingCount: number = IFC_NEAR_CACHE_LIMITS.entries;
  for (let i = near.length - 1; i >= 0; i--) {
    const row = near[i];
    if (
      row.bytes > IFC_NEAR_CACHE_LIMITS.singleBytes ||
      row.bytes > remainingBytes ||
      !remainingCount
    )
      continue;
    row.admit = true;
    remainingBytes -= row.bytes;
    remainingCount--;
  }
  return near;
}

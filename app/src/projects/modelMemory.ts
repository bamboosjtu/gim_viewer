type HeapInfo = { jsHeapSizeLimit: number; usedJSHeapSize: number };

export function heapHeadroom(): number | undefined {
  const heap = (globalThis.performance as Performance & { memory?: HeapInfo })
    ?.memory;
  if (
    !heap ||
    !(heap.jsHeapSizeLimit > 0) ||
    !Number.isFinite(heap.usedJSHeapSize)
  )
    return;
  return Math.max(0, heap.jsHeapSizeLimit - heap.usedJSHeapSize);
}

export class ModelMemoryError extends Error {
  constructor(
    action: string,
    readonly retryBytes?: number,
  ) {
    super(action + "的可用内存不足，已暂缓，原始来源可读");
    this.name = "ModelMemoryError";
  }
}

export function requireMemory(
  bytes: number,
  available: number | null | undefined,
  action: string,
) {
  if (available != null && bytes > available)
    throw new ModelMemoryError(action, bytes);
}

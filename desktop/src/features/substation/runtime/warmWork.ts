/** Resume in another task so pending input and worker frame messages can run. */
export function yieldWarmWork(): Promise<void> {
  const scheduler = (globalThis as { scheduler?: { yield?: () => Promise<void> } }).scheduler;
  return scheduler?.yield?.() ?? new Promise<void>((r) => setTimeout(r, 0));
}

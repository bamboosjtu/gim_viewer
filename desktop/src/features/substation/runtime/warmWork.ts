/** Resume in another task so pending input and worker frame messages can run. */
export function yieldWarmWork(): Promise<void> {
  return new Promise<void>((resolve) => setTimeout(resolve, 0));
}

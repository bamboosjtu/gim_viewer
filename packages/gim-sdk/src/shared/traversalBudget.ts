/** Depth zero admits only a traversal root; an occurrence limit of zero admits nothing. */
export function traversalBudget(options: {
  maxOccurrences?: number;
  maxDepth?: number;
}) {
  function limit(value: number | undefined, fallback: number, name: string) {
    if (value === undefined) return fallback;
    if (!Number.isSafeInteger(value) || value < 0)
      throw new RangeError(name + " must be a non-negative safe integer");
    return value;
  }
  return {
    maxOccurrences: limit(options.maxOccurrences, 500_000, "maxOccurrences"),
    maxDepth: limit(options.maxDepth, 128, "maxDepth"),
  };
}

/** Explicit owner-checked presentation binding; dispose restores the previous port. */
export interface PortBinding<T> {
  bind(value: T): () => void;
  require(label: string): T;
}
export function createPortBinding<T>(): PortBinding<T> {
  let value: T | undefined;
  return {
    bind(next) {
      const previous = value;
      value = next;
      return () => {
        if (value === next) value = previous;
      };
    },
    require(label) {
      if (value === undefined) throw Error(label);
      return value;
    },
  };
}

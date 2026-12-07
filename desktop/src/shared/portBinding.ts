/** Explicit owner-checked presentation binding; dispose restores the previous port. */
export interface PortBinding<T> {
  bind(value: T): () => void;
  require(label: string): T;
}
export function createPortBinding<T>(): PortBinding<T> {
  let owner: { value: T } | undefined;
  return {
    bind(next) {
      const previous = owner;
      const current = { value: next };
      owner = current;
      return () => {
        if (owner === current) owner = previous;
      };
    },
    require(label) {
      const value = owner?.value;
      if (value === undefined) throw Error(label);
      return value;
    },
  };
}

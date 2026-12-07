/** Window-owned viewport capability, supplied by the application composition root. */
export let container: HTMLElement;
let owner: object | undefined;
export function bind(port: { container: HTMLElement }): () => void {
  const current = {};
  const previousOwner = owner;
  const previous = container;
  owner = current;
  if ('container' in port) container = port.container;
  return () => {
    if (owner !== current) return;
    owner = previousOwner;
    container = previous;
  };
}

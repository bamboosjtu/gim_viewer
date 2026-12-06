/** Window-owned viewport capability, supplied by the application composition root. */
export let container: HTMLElement;
export function bind(port: { container: HTMLElement }): () => void {
  const previous = container;
  if ('container' in port) container = port.container;
  return () => {
    if (container === port.container) container = previous;
  };
}

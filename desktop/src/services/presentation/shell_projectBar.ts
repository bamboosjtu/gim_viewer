// App-injected presentation callbacks and DOM handles. No runtime UI import.
interface Port {
  refreshNavigatorTitle: () => void;
  setProjectIdentity: (
    name: string | null,
    kind: 'substation' | 'transmission_line' | 'equipment' | null,
  ) => void;
}
export let refreshNavigatorTitle: Port['refreshNavigatorTitle'];
export let setProjectIdentity: Port['setProjectIdentity'];
let owner: object | undefined;
export function bind(port: Port): () => void {
  const current = {};
  const previousOwner = owner;
  const previous = { refreshNavigatorTitle, setProjectIdentity };
  owner = current;
  if ('refreshNavigatorTitle' in port) refreshNavigatorTitle = port.refreshNavigatorTitle;
  if ('setProjectIdentity' in port) setProjectIdentity = port.setProjectIdentity;
  return () => {
    if (owner !== current) return;
    owner = previousOwner;
    refreshNavigatorTitle = previous.refreshNavigatorTitle;
    setProjectIdentity = previous.setProjectIdentity;
  };
}

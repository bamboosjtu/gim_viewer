interface ReadinessState {
  projectSession: {
    loaded: boolean;
    lineMap: unknown;
    observeIdentity(listener: () => void): () => void;
  };
  currentProjectType: string | null;
  currentGimGraph: unknown;
  currentIfcEntries: readonly unknown[];
  viewerCommands: EventTarget;
  engineering: {
    snapshot: unknown;
    sources: unknown;
    buildPending: boolean;
    treeStatus: string;
    status: string;
    ifcGeometryFinished: boolean;
    listeners: Set<() => void>;
  };
}

export function validationReady(state: ReadinessState) {
  if (!state.projectSession.loaded) return false;
  if (state.currentProjectType === 'transmission_line')
    return !!state.projectSession.lineMap && !!state.currentGimGraph;
  const e = state.engineering;
  return (
    (!state.currentIfcEntries.length || e.ifcGeometryFinished) &&
    !!e.snapshot &&
    !!e.sources &&
    !e.buildPending &&
    e.treeStatus === 'ready' &&
    (e.status === 'ready' || e.status === 'partial')
  );
}

export function observeValidationReady(state: ReadinessState, refresh: () => void) {
  state.viewerCommands.addEventListener('change', refresh);
  state.engineering.listeners.add(refresh);
  const stop = state.projectSession.observeIdentity(() => {
    state.engineering.listeners.add(refresh);
    refresh();
  });
  return () => {
    stop();
    state.viewerCommands.removeEventListener('change', refresh);
    state.engineering.listeners.delete(refresh);
  };
}

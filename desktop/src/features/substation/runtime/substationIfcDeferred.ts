import type {
  SubstationBackgroundCoordinator,
  SubstationBackgroundGate,
} from './substationBackgroundRuntime.js';

export interface SubstationIfcDeferredOptions {
  startSpatialSemantic?: () => Promise<boolean>;
  startStdSld?: () => Promise<boolean>;
  startCachePersistence?: () => Promise<void>;
}

/** The first submitted frame and the IFC tail may race. Register each task once. */
export function createDeferredIfcTasks(
  { startSpatialSemantic, startStdSld, startCachePersistence }: SubstationIfcDeferredOptions,
  background: SubstationBackgroundCoordinator,
  isCurrent: () => boolean,
) {
  let deferredStarted = false;
  return (gate: SubstationBackgroundGate = 'allIfcReady') => {
    if (deferredStarted || !isCurrent()) return;
    deferredStarted = true;
    if (startSpatialSemantic)
      background.enqueue({
        task: 'spatialSemanticCacheRestore',
        priority: 1,
        heavy: false,
        startAfter: 'interactive',
        run: async () => {
          await startSpatialSemantic();
        },
      });
    if (startStdSld)
      background.enqueue({
        task: 'stdSld',
        priority: 2,
        heavy: false,
        startAfter: gate,
        run: async () => {
          await startStdSld();
        },
      });
    if (startCachePersistence)
      background.enqueue({
        task: 'cachePersistence',
        priority: 10,
        heavy: true,
        startAfter: gate,
        run: startCachePersistence,
      });
  };
}

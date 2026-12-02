import type {
  SubstationBackgroundCoordinator,
  SubstationBackgroundGate,
} from './substationBackgroundRuntime.js';
import { reportBackgroundError } from '../../../utils/backgroundErrors.js';
import { logger } from '../../../utils/logger.js';

export interface SubstationIfcDeferredOptions {
  /** Start optional spatial semantic only after first interactive. */
  startSpatialSemantic?: () => void | Promise<unknown>;
  /** Start STD/SLD parsing or cache restore only after first interactive. */
  startStdSld?: () => void | Promise<unknown>;
  /** Start cold cache persistence only after first interactive. */
  startCachePersistence?: () => void | Promise<unknown>;
  /** Schedule optional spatial work through the substation coordinator. */
  scheduleSpatialSemantic?: (
    coordinator: SubstationBackgroundCoordinator,
    readinessGate: SubstationBackgroundGate,
  ) => void;
  /** Schedule STD/SLD through the substation coordinator. */
  scheduleStdSld?: (
    coordinator: SubstationBackgroundCoordinator,
    gate?: SubstationBackgroundGate,
  ) => void;
  /** Schedule cold persistence through the substation coordinator. */
  scheduleCachePersistence?: (
    coordinator: SubstationBackgroundCoordinator,
    readinessGate: SubstationBackgroundGate,
  ) => void;
}
export function createDeferredIfcTasks(
  options: SubstationIfcDeferredOptions,
  background: SubstationBackgroundCoordinator,
  isCurrent: () => boolean,
) {
  let deferredStarted = false;
  return (presentationGate: SubstationBackgroundGate = 'allIfcReady') => {
    if (deferredStarted || !isCurrent()) return;
    deferredStarted = true;
    const start = (
      label: string,
      starter?: () => void | Promise<unknown>,
      scheduler?: (
        coordinator: SubstationBackgroundCoordinator,
        gate: SubstationBackgroundGate,
      ) => void,
      gate: SubstationBackgroundGate = 'allIfcReady',
    ) => {
      try {
        if (scheduler) scheduler(background, gate);
        else if (starter) void Promise.resolve(starter()).catch(reportBackgroundError);
      } catch (error) {
        logger.warn(`[GIM] 启动${label}失败，继续 IFC 后台加载:`, error);
      }
    };
    start('IFC 空间语义', options.startSpatialSemantic, options.scheduleSpatialSemantic);
    start('STD/SLD', options.startStdSld, options.scheduleStdSld, presentationGate);
    start(
      '缓存持久化',
      options.startCachePersistence,
      options.scheduleCachePersistence,
      presentationGate,
    );
  };
}

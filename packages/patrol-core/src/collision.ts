export {
  buildPatrolAsset,
  bodyHits,
  sphereSweepHits,
  supportHeight,
  visitTriangles,
  type PlacedAsset,
} from "./collision/patrolGeometry.js";
export { solvePatrolStep } from "./collision/patrolStep.js";
export type { PatrolAsset } from "./patrolSpatialAsset.js";
export {
  barrierSection,
  crossBarrier,
  type BarrierSection,
} from "./collision/barrierCrossing.js";

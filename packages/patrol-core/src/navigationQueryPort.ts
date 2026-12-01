import type { Box3, Matrix4, Vector3 } from "three";
export { ifcWalkRole } from "./ifcWalkRole.js";
export { walkStep } from "./walking.js";

export const patrolProfile = Object.freeze({
  version: 1,
  eyeHeight: 1.68,
  height: 1.78,
  radius: 0.27,
  stepUp: 0.3,
  stepDown: 0.3,
  maxSlopeDegrees: 38,
  walk: 1.45,
  fast: 2.8,
});
import type { PatrolPart } from "./patrolSpatialAsset.js";
export type { PatrolPart } from "./patrolSpatialAsset.js";
export interface PatrolSource {
  id: string;
  assetKey: string;
  /** The IFC worker holds one open model across consecutive requests. */
  residentModel?: string;
  bounds: Box3;
  matrix: Matrix4;
  support: boolean;
  sourceIdentity?: {
    path: string;
    expressId?: number;
    globalId?: string;
    ifcType?: string;
    name?: string;
  };
  surfaceOnly?: boolean;
  stairs?: boolean;
  groundFitting?: boolean;
  estimatedSteelSections?: number;
  approximate?: boolean;
  compiledPreviewShapes?: readonly string[];
  estimatedGeometryCount?: number;
  approximationReasons?: Record<string, string[]>;
  door?: import("./doorMotion.js").DoorMotionDescriptor;
  doorAddress?: {
    path: string;
    expressId: number;
    parts?: number[];
    openingHost?: number;
  };
  load: (signal: AbortSignal) => Promise<PatrolPart[]>;
}
export interface PatrolDirectory {
  sources: PatrolSource[];
  unknown: string[];
}
export interface PatrolPose {
  estimated?: boolean;
  feet: Vector3;
  yaw: number;
  pitch: number;
  sourceId: string;
}
export type StepResult =
  | { feet: Vector3; sourceId: string; estimated?: boolean }
  | {
      reason: string;
      blockerId?: string;
      triangleIndex?: number;
      partIndex?: number;
      geometryId?: number;
      sourceName?: string;
      contactNormal?: Vector3;
      estimated?: boolean;
    };
export interface NavigationQueryPort {
  step(from: Vector3, to: Vector3): StepResult;
}

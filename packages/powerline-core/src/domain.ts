import { MOBILE_PARSER_VERSION } from "@gim/contracts-native";
export { MOBILE_PARSER_VERSION };
import type { LineParserTextFile } from "./lineParserCache.js";
import type { CrossingClassification } from "./crossingClassification.js";
import {
  readProjectSources,
  pick,
  type ProjectionProgress,
} from "./projectSources.js";
import {
  createProjectObjects,
  indexTowers,
  indexMemberships,
  projectCrossings,
} from "./projectObjects.js";
import { projectSpans } from "./projectSpans.js";
import { projectTree } from "./projectTree.js";
export {
  coordinateFromBlha,
  horizontalDistance,
} from "./projectCoordinates.js";

export const PREVIEW_VERSION = "hnum-xz-v1";
export type Coordinate = [number, number, number?]; // longitude, latitude, elevation
export type ObjectKind =
  "project" | "line" | "strain" | "tower" | "span" | "cross";
export interface Finding {
  severity: "INFO" | "WARNING" | "ERROR";
  code: string;
  message: string;
  objectId?: string;
  source?: string;
}
export interface Attribute {
  label: string;
  key: string;
  value: string;
  source: string;
  raw?: string;
}
export interface BusinessObject {
  id: string;
  kind: ObjectKind;
  name: string;
  type?: string;
  sourcePath?: string;
  coordinate?: Coordinate;
  geometry?: Coordinate[];
  /** Geographic crossing paths, split at each LINE, file and unresolved endpoint. */
  crossingPaths?: Array<{
    source: string;
    lineIndex: number;
    points: Coordinate[];
  }>;
  sourceRefs: string[];
  attributes: Attribute[];
  lineIds: string[];
  strainIds: string[];
  relatedIds: string[];
  height?: string;
  azimuth?: number;
  startTowerId?: string;
  endTowerId?: string;
  horizontalMeters?: number;
  spatialMeters?: number;
  rawWireIds?: string[];
  wireCounts?: Record<string, number>;
  previewRef?: string;
  crossing?: CrossingClassification;
  businessCode?: string;
}
export interface RawWire {
  id: string;
  sourcePath: string;
  start?: Coordinate;
  end?: Coordinate;
  startTowerId?: string;
  endTowerId?: string;
  type: string;
  jumper: boolean;
  sourceRefs: string[];
  attributes: Attribute[];
}
export interface TreeNode {
  id: string;
  objectId: string;
  label: string;
  children: TreeNode[];
}
export interface PowerlineProject {
  id: string;
  name: string;
  sourceSha256: string;
  sourceSize: number;
  parserVersion: string;
  objects: BusinessObject[];
  rawWires: RawWire[];
  tree: TreeNode;
  findings: Finding[];
  bounds?: [number, number, number, number];
  geometryLengthMeters: number;
  counts: Record<ObjectKind, number>;
}
export interface ProjectIdentity {
  id: string;
  name: string;
  sha256: string;
  size: number;
}

function summarizeProject(
  objects: BusinessObject[],
  spanMap: Map<string, BusinessObject>,
  lines: BusinessObject[],
  findings: Finding[],
) {
  let bounds: PowerlineProject["bounds"];
  for (const object of objects) {
    const points = object.geometry?.length
      ? object.geometry
      : object.coordinate
        ? [object.coordinate]
        : [];
    for (const [longitude, latitude] of points) {
      if (bounds) {
        bounds[0] = Math.min(bounds[0], longitude);
        bounds[1] = Math.min(bounds[1], latitude);
        bounds[2] = Math.max(bounds[2], longitude);
        bounds[3] = Math.max(bounds[3], latitude);
      } else {
        bounds = [longitude, latitude, longitude, latitude];
      }
    }
  }
  const counts = {
    project: 0,
    line: 0,
    strain: 0,
    tower: 0,
    span: 0,
    cross: 0,
  };
  objects.forEach((o) => counts[o.kind]++);
  const geometryLengthMeters = [...spanMap.values()].reduce(
    (s, o) => s + (o.horizontalMeters ?? 0),
    0,
  );
  for (const line of lines) {
    const raw = pick(line.attributes, ["LINELENGTH", "线路长度"]);
    const expected = raw ? Number(raw) * 1000 : NaN;
    const measured = objects
      .filter((o) => o.kind === "span" && o.lineIds.includes(line.id))
      .reduce((s, o) => s + (o.horizontalMeters ?? 0), 0);
    if (
      Number.isFinite(expected) &&
      expected > 0 &&
      Math.abs(expected - measured) / expected > 0.05
    )
      findings.push({
        severity: "WARNING",
        code: "length-difference",
        message: `源线路长度 ${raw} km 与去重档水平长度 ${(measured / 1000).toFixed(3)} km 存在差异`,
        objectId: line.id,
      });
  }
  return { bounds, counts, geometryLengthMeters };
}

/** Shared projection: source records, unique business objects and occurrence tree are separate. */
export function buildPowerlineProject(
  files: LineParserTextFile[],
  identity: ProjectIdentity,
  progress?: ProjectionProgress,
): PowerlineProject {
  return projectPowerlineSources(
    readProjectSources(files, progress),
    identity,
    progress,
  );
}

export function projectPowerlineSources(
  sources: ReturnType<typeof readProjectSources>,
  identity: ProjectIdentity,
  progress?: ProjectionProgress,
): PowerlineProject {
  const { nodes, findings } = sources;
  const index = createProjectObjects(sources, identity.name);
  const { objects, projectObj } = index;
  progress?.("建立杆塔索引", 0, nodes.length);
  const stringTowers = indexTowers(sources, index);
  const memberships = indexMemberships(sources.root, index);
  const { rawWires, spanMap, wireSpan } = projectSpans(
    sources,
    index,
    stringTowers,
    memberships,
    progress,
  );
  projectCrossings(sources, index, memberships);
  const { tree, lines } = projectTree(index, sources.resolveNode, wireSpan);
  const { bounds, counts, geometryLengthMeters } = summarizeProject(
    objects,
    spanMap,
    lines,
    findings,
  );
  for (const node of nodes)
    for (const diagnostic of node.sourceDiagnostics ?? [])
      findings.push({
        severity: "WARNING",
        code: "source-field-ambiguous",
        source: diagnostic.path,
        message: `${diagnostic.field} 在原文行 ${diagnostic.lines.join("、")} 存在候选：${diagnostic.values.join(" / ")}`,
      });
  progress?.("空间索引就绪", objects.length, objects.length);
  return {
    id: identity.id,
    name: projectObj.name,
    sourceSha256: identity.sha256,
    sourceSize: identity.size,
    parserVersion: MOBILE_PARSER_VERSION,
    objects,
    rawWires,
    tree,
    findings,
    bounds,
    geometryLengthMeters,
    counts,
  };
}

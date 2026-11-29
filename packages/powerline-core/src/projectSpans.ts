import { lineSourceId } from "./entityIdentity.js";
import type { BusinessObject, Coordinate, RawWire, Finding } from "./domain.js";
import type { GimGraphNode } from "./gimGraphTypes.js";
import {
  coordinateFromBlha,
  horizontalDistance,
} from "./projectCoordinates.js";
import {
  entity,
  pathKey,
  unique,
  pick,
  type ProjectSources,
  type ProjectionProgress,
} from "./projectSources.js";
import type { ProjectObjects, indexMemberships } from "./projectObjects.js";
type Memberships = ReturnType<typeof indexMemberships>;
const coordKey = (c: Coordinate) => `${c[0].toFixed(7)},${c[1].toFixed(7)}`;

function towerOwner(
  { cache }: ProjectSources,
  objects: BusinessObject[],
  stringTowers: Map<string, Set<string>>,
) {
  const towerByCoordinate = new Map<string, string[]>();
  for (const t of objects.filter((o) => o.kind === "tower" && o.coordinate)) {
    const k = coordKey(t.coordinate!);
    towerByCoordinate.set(k, [...(towerByCoordinate.get(k) ?? []), t.id]);
  }
  return (ref: string | undefined, sourcePath: string, coord?: Coordinate) => {
    const path = ref && cache.resolveOriginalPath(ref, sourcePath);
    const owners = path ? stringTowers.get(path) : undefined;
    if (owners?.size === 1) return [...owners][0];
    const candidates = coord
      ? towerByCoordinate.get(coordKey(coord))
      : undefined;
    return candidates?.length === 1 ? candidates[0] : undefined;
  };
}

function resolveWire(
  n: GimGraphNode,
  parent: GimGraphNode | undefined,
  ev: ReturnType<ProjectSources["evidence"]>,
  owner: ReturnType<typeof towerOwner>,
  objectById: Map<string, BusinessObject>,
): RawWire {
  const props = { ...parent?.rawProps, ...n.rawProps };
  let start = coordinateFromBlha(props["POINT0.BLHA"]),
    end = coordinateFromBlha(props["POINT1.BLHA"]);
  const startId = owner(
    props.BACKSTRING ?? props["POINT0.STRING"],
    n.rawProps.BACKSTRING == null && parent?.rawProps.BACKSTRING != null
      ? parent.path
      : n.path,
    start,
  );
  const endId = owner(
    props.FRONTSTRING ?? props["POINT1.STRING"],
    n.rawProps.FRONTSTRING == null && parent?.rawProps.FRONTSTRING != null
      ? parent.path
      : n.path,
    end,
  );
  start ??= startId ? objectById.get(startId)?.coordinate : undefined;
  end ??= endId ? objectById.get(endId)?.coordinate : undefined;
  const jumper =
    props.ISJUMPER === "1" ||
    (!!startId && startId === endId) ||
    (!!start && !!end && horizontalDistance(start, end) < 0.01);
  const type =
    pick(ev.attrs, ["DEVICETYPE", "WIRETYPE"])?.toUpperCase() ?? "UNKNOWN";
  return {
    id: lineSourceId("wire", n.path),
    sourcePath: n.path,
    start,
    end,
    startTowerId: startId,
    endTowerId: endId,
    type,
    jumper,
    sourceRefs: ev.refs,
    attributes: ev.attrs,
  };
}

function spanForWire(
  raw: RawWire,
  spanMap: Map<string, BusinessObject>,
  { objects, objectById }: ProjectObjects,
) {
  const {
    start,
    end,
    startTowerId: startId,
    endTowerId: endId,
    sourcePath,
  } = raw;
  const ends = [
    startId ?? (start ? coordKey(start) : `unknown:${sourcePath}:0`),
    endId ?? (end ? coordKey(end) : `unknown:${sourcePath}:1`),
  ];
  const reverse = ends[0] > ends[1];
  const key = [...ends].sort().join("|");
  let span = spanMap.get(key);
  if (!span) {
    const a = reverse ? end : start,
      b = reverse ? start : end;
    span = {
      id: `span:${key}`,
      kind: "span",
      name: `${objectById.get(reverse ? endId! : startId!)?.name ?? "未关联塔位"} — ${objectById.get(reverse ? startId! : endId!)?.name ?? "未关联塔位"}`,
      sourcePath: sourcePath,
      sourceRefs: [],
      attributes: [],
      lineIds: [],
      strainIds: [],
      relatedIds: [],
      rawWireIds: [],
      wireCounts: {},
      startTowerId: reverse ? endId : startId,
      endTowerId: reverse ? startId : endId,
    };
    if (a && b) {
      span.geometry = [a, b];
      span.coordinate = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
      span.horizontalMeters = horizontalDistance(a, b);
      span.spatialMeters =
        a[2] != null && b[2] != null
          ? Math.hypot(span.horizontalMeters, a[2] - b[2])
          : span.horizontalMeters;
    }
    spanMap.set(key, span);
    objects.push(span);
    objectById.set(span.id, span);
  }
  return span;
}
function attachWire(
  raw: RawWire,
  span: BusinessObject,
  index: ProjectObjects,
  nodeMembership: Memberships,
  findings: Finding[],
) {
  const {
    type,
    start,
    end,
    startTowerId: startId,
    endTowerId: endId,
    sourcePath,
  } = raw;
  span.rawWireIds!.push(raw.id);
  span.wireCounts![type] = (span.wireCounts![type] ?? 0) + 1;
  span.sourceRefs = unique([...span.sourceRefs, ...raw.sourceRefs]);
  if (!span.attributes.length) span.attributes = raw.attributes;
  const mem = nodeMembership.get(pathKey(sourcePath));
  span.lineIds = unique([...span.lineIds, ...(mem?.lines ?? [])]);
  span.strainIds = unique([...span.strainIds, ...(mem?.strains ?? [])]);
  for (const tid of [startId, endId])
    if (tid) {
      span.relatedIds = unique([...span.relatedIds, tid]);
      const t = index.objectById.get(tid);
      if (t) t.relatedIds = unique([...t.relatedIds, span.id]);
    }
  if (!start || !end)
    findings.push({
      severity: "WARNING",
      code: "wire-endpoint",
      message: "导线端点缺少有效坐标",
      source: sourcePath,
      objectId: span.id,
    });
  if (!startId || !endId)
    findings.push({
      severity: "INFO",
      code: "span-topology",
      message: "档端点尚未通过引用关联到杆塔；保留原始挂点坐标",
      source: sourcePath,
      objectId: span.id,
    });
}

export function projectSpans(
  sources: ProjectSources,
  index: ProjectObjects,
  stringTowers: Map<string, Set<string>>,
  membership: Memberships,
  progress?: ProjectionProgress,
) {
  const { nodes, evidence, findings } = sources;
  const rawWires: RawWire[] = [];
  const spanMap = new Map<string, BusinessObject>();
  const wireSpan = new Map<string, string>();
  const owner = towerOwner(sources, index.objects, stringTowers);
  // Explicit grouping parent lets a WIRE inherit BACKSTRING/FRONTSTRING and ISJUMPER.
  const wireParent = new Map<string, GimGraphNode>();
  for (const n of nodes.filter(
    (n) => n.rawProps.GROUPTYPE?.toUpperCase() === "WIRE",
  ))
    for (const c of n.children) wireParent.set(pathKey(c.path), n);
  progress?.("合并物理档", 0, nodes.length);
  for (const n of nodes.filter((n) => entity(n) === "WIRE")) {
    const raw = resolveWire(
      n,
      wireParent.get(pathKey(n.path)),
      evidence(n),
      owner,
      index.objectById,
    );
    rawWires.push(raw);
    if (raw.jumper) {
      if (raw.startTowerId)
        index.objectById.get(raw.startTowerId)?.relatedIds.push(raw.id);
      continue;
    }
    const span = spanForWire(raw, spanMap, index);
    wireSpan.set(pathKey(n.path), span.id);
    attachWire(raw, span, index, membership, findings);
  }
  return { rawWires, spanMap, wireSpan };
}

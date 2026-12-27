import { withCrossingCode } from "./crossingClassification.js";
import { geographicPaths } from "./linePaths.js";
import type { BusinessObject, ObjectKind } from "./domain.js";
import type { GimGraphNode } from "./gimGraphTypes.js";
import { coordinateFromBlha } from "./projectCoordinates.js";
import {
  entity,
  pathKey,
  unique,
  pick,
  type ProjectSources,
} from "./projectSources.js";
import {
  parsePointLine,
  classifyLineMod,
} from "@gim/gim-primitives/geometry/lineModParser.js";
import {
  lineSourceId,
  isTowerGroup,
  identifyCrossing,
  identifyTower,
} from "./entityIdentity.js";

export type ProjectObjects = ReturnType<typeof createProjectObjects>;
export function createProjectObjects(
  { nodes, root, evidence }: ProjectSources,
  name: string,
) {
  const objects: BusinessObject[] = [];
  const objectById = new Map<string, BusinessObject>();
  const nodeObjects = new Map<string, string>();
  const make = (n: GimGraphNode, kind: ObjectKind): BusinessObject => {
    const ev = evidence(n);
    const obj: BusinessObject = {
      id: lineSourceId(kind, n.path),
      kind,
      name: pick(ev.attrs, ["NAME", "名称"]) ?? n.name,
      sourcePath: n.path,
      sourceRefs: ev.refs,
      attributes: ev.attrs,
      lineIds: [],
      strainIds: [],
      relatedIds: [],
    };
    objects.push(obj);
    objectById.set(obj.id, obj);
    nodeObjects.set(pathKey(n.path), obj.id);
    return obj;
  };
  const projectObj = make(root, "project");
  projectObj.name =
    pick(projectObj.attributes, ["PROJECTNAME", "NAME"]) ?? name;
  for (const n of nodes) {
    if (entity(n) === "F2SYSTEM") make(n, "line");
    else if (entity(n) === "F3SYSTEM") make(n, "strain");
  }
  return { projectObj, objects, objectById, nodeObjects, make };
}

export function indexTowers(sources: ProjectSources, { make }: ProjectObjects) {
  const { nodes, cache, evidence, findings } = sources;
  const towerNodes = nodes.filter(isTowerGroup);
  const stringTowers = new Map<string, Set<string>>();
  for (const n of towerNodes) {
    const obj = make(n, "tower");
    const { name, devices } = identifyTower(
      n,
      sources,
      obj.attributes,
      obj.sourceRefs,
    );
    obj.name = name;
    obj.sourceRefs = unique(obj.sourceRefs);
    obj.type = pick(obj.attributes, ["TYPE", "杆塔型号", "塔型", "TOWERTYPE"]);
    obj.height = pick(obj.attributes, [
      "NOMINALHEIGHT",
      "呼称高",
      "TOWERHEIGHT",
      "杆塔高度",
      "HEIGHT",
    ]);
    obj.coordinate = coordinateFromBlha(n.rawProps.BLHA);
    const azimuth = Number(n.rawProps.BLHA?.split(",")[3]);
    if (Number.isFinite(azimuth)) obj.azimuth = azimuth;
    const mods = unique(
      [evidence(n).mods, ...devices.map((c) => evidence(c).mods)].flat(),
    );
    obj.previewRef = mods.find((p) =>
      /^\uFEFF?\s*HNum\s*,/im.test(cache.getText(p) ?? ""),
    );
    for (const [k, ref] of Object.entries(n.rawProps))
      if (/^STRING\d+\.STRING$/.test(k)) {
        const path = cache.resolveOriginalPath(ref, n.path);
        if (!path) continue;
        const owners = stringTowers.get(path) ?? new Set();
        owners.add(obj.id);
        stringTowers.set(path, owners);
      }
    if (!obj.coordinate && obj.geometry?.length) {
      const n = obj.geometry.length;
      obj.coordinate = [
        obj.geometry.reduce((sum, p) => sum + p[0], 0) / n,
        obj.geometry.reduce((sum, p) => sum + p[1], 0) / n,
      ];
    }
    if (!obj.coordinate)
      findings.push({
        severity: "WARNING",
        code: "tower-coordinate",
        message: "杆塔缺少有效 BLHA，仍可在对象列表查阅",
        objectId: obj.id,
      });
  }
  return stringTowers;
}

export function indexMemberships(
  root: GimGraphNode,
  { nodeObjects, objectById }: ProjectObjects,
) {
  // Membership follows occurrences, not a single parent pointer. Avoid exponential revisits.
  const membershipSeen = new Set<string>();
  function memberships(
    n: GimGraphNode,
    line?: string,
    strain?: string,
    trail = new Set<string>(),
  ) {
    if (trail.has(n.path)) return;
    const id = nodeObjects.get(pathKey(n.path));
    const obj = id ? objectById.get(id) : undefined;
    if (obj?.kind === "line") line = obj.id;
    if (obj?.kind === "strain") strain = obj.id;
    const key = `${n.path}|${line ?? ""}|${strain ?? ""}`;
    if (membershipSeen.has(key)) return;
    membershipSeen.add(key);
    if (obj) {
      if (line) obj.lineIds = unique([...obj.lineIds, line]);
      if (strain) obj.strainIds = unique([...obj.strainIds, strain]);
    }
    nodeMembership.set(pathKey(n.path), {
      lines: unique([
        ...(nodeMembership.get(pathKey(n.path))?.lines ?? []),
        ...(line ? [line] : []),
      ]),
      strains: unique([
        ...(nodeMembership.get(pathKey(n.path))?.strains ?? []),
        ...(strain ? [strain] : []),
      ]),
    });
    const next = new Set(trail).add(n.path);
    for (const c of n.children) memberships(c, line, strain, next);
  }
  const nodeMembership = new Map<
    string,
    { lines: string[]; strains: string[] }
  >();
  memberships(root);
  return nodeMembership;
}

export function projectCrossings(
  { nodes, cache, evidence, findings }: ProjectSources,
  { make }: ProjectObjects,
  nodeMembership: ReturnType<typeof indexMemberships>,
) {
  let ordinal = 0;
  for (const n of nodes.filter((n) => entity(n) === "CROSS")) {
    ordinal++;
    const obj = make(n, "cross");
    const membership = nodeMembership.get(pathKey(n.path));
    obj.lineIds = membership?.lines ?? [];
    obj.strainIds = membership?.strains ?? [];
    const ev = evidence(n);
    obj.crossing = identifyCrossing(n, ev.attrs);
    obj.type = obj.crossing.label;
    obj.businessCode = pick(ev.attrs, ["CODE"]);
    obj.name = obj.crossing.name ?? `${obj.crossing.label} ${ordinal}`;
    if (obj.crossing.status !== "identified")
      findings.push({
        severity: "WARNING",
        code: `cross-type-${obj.crossing.status}`,
        message:
          obj.crossing.status === "conflict"
            ? "跨越物 FAM 同时包含多个类型键族，保留冲突证据"
            : "跨越物 FAM 缺少可辨识的类型键族",
        source: n.path,
        objectId: obj.id,
      });
    obj.coordinate = coordinateFromBlha(n.rawProps.BLHA);
    for (const mod of ev.mods) {
      const text = cache.getText(mod);
      if (!text || classifyLineMod(text) !== "text-point-line") continue;
      try {
        const data = parsePointLine(text, mod, "CROSS");
        appendCrossing(obj, mod, data, findings);
      } catch {
        findings.push({
          severity: "WARNING",
          code: "cross-mod",
          message: "跨越物点线 MOD 无法投影，原始文件可查阅",
          source: mod,
          objectId: obj.id,
        });
      }
    }
    if (!obj.coordinate && obj.geometry?.length) {
      const n = obj.geometry.length;
      obj.coordinate = [
        obj.geometry.reduce((sum, p) => sum + p[0], 0) / n,
        obj.geometry.reduce((sum, p) => sum + p[1], 0) / n,
      ];
    }
    if (!obj.coordinate)
      findings.push({
        severity: "WARNING",
        code: "cross-coordinate",
        message: "跨越物无可用位置",
        objectId: obj.id,
      });
  }
  for (const n of nodes.filter(
    (n) =>
      n.rawProps.GROUPTYPE?.toUpperCase() === "CROSS" && !n.children.length,
  ))
    findings.push({
      severity: "INFO",
      code: "empty-cross-group",
      message: "空跨越组保留为源结构，不生成跨越物",
      source: n.path,
    });
}

function appendCrossing(
  obj: BusinessObject,
  mod: string,
  data: ReturnType<typeof parsePointLine>,
  findings: ProjectSources["findings"],
) {
  for (const d of data.diagnostics)
    findings.push({
      severity: "WARNING",
      code: "cross-" + d.reason,
      message: "点线声明异常，第 " + d.line + " 行",
      source: mod,
      objectId: obj.id,
    });
  if (data.space !== "geographic") return;
  const all = (obj.geometry ??= []);
  for (const p of data.points) all.push([p.lon, p.lat, p.alt]);
  const paths = (obj.crossingPaths ??= []);
  for (const part of geographicPaths(data))
    paths.push({ source: mod, ...part });
  obj.businessCode ??= data.code;
  const c = obj.crossing;
  if (!c || !data.code) return;
  if (c.feature && c.feature.code !== data.code) {
    obj.crossing = {
      ...c,
      installation: "unknown",
      label: c.kind === "communication" ? "通信线（敷设方式未定）" : c.label,
      feature: { ...c.feature, conflict: true },
    };
  } else if (!c.feature?.conflict)
    obj.crossing = withCrossingCode(c, data.code, mod);
  obj.type = obj.crossing!.label;
  if (obj.crossing!.feature?.conflict)
    findings.push({
      severity: "WARNING",
      code: "cross-code-conflict",
      message: "地物代码与另一来源冲突",
      source: mod,
      objectId: obj.id,
    });
}

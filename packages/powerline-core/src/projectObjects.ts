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
import { classifyCrossing } from "./crossingClassification.js";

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
      id: `${kind}:${pathKey(n.path)}`,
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

export function indexTowers(
  { nodes, cache, resolveNode, evidence, findings }: ProjectSources,
  { make }: ProjectObjects,
) {
  const towerNodes = nodes.filter(
    (n) =>
      entity(n) === "F4SYSTEM" &&
      n.rawProps.GROUPTYPE?.toUpperCase() === "TOWER",
  );
  const stringTowers = new Map<string, Set<string>>();
  for (const n of towerNodes) {
    const obj = make(n, "tower");
    const devices = n.children.filter((c) => entity(c) === "TOWER_DEVICE");
    const towerRefs = new Set(
      Object.entries(n.rawProps)
        .filter(([key]) => /^TOWER\d+$/.test(key))
        .map(([, ref]) => resolveNode(ref, n.path)?.path)
        .filter(Boolean),
    );
    for (const c of devices) {
      const ev = evidence(c);
      obj.sourceRefs.push(...ev.refs);
      const isTower = towerRefs.size
        ? towerRefs.has(c.path)
        : ev.attrs.some(
            (a) => a.key === "DEVICETYPE" && a.value.toUpperCase() === "TOWER",
          ) ||
          ev.mods.some((p) =>
            /^\uFEFF?\s*HNum\s*,/im.test(cache.getText(p) ?? ""),
          );
      if (isTower) obj.attributes.push(...ev.attrs);
    }
    obj.sourceRefs = unique(obj.sourceRefs);
    obj.name =
      pick(obj.attributes, [
        "TOWERNUMBER",
        "TOWERNO",
        "杆塔编号",
        "塔号",
        "NAME",
      ]) ?? n.name;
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
  { make, objects }: ProjectObjects,
  nodeMembership: ReturnType<typeof indexMemberships>,
) {
  for (const n of nodes.filter((n) => entity(n) === "CROSS")) {
    const obj = make(n, "cross");
    const membership = nodeMembership.get(pathKey(n.path));
    obj.lineIds = membership?.lines ?? [];
    obj.strainIds = membership?.strains ?? [];
    const ev = evidence(n);
    const ownFamPaths = new Set(n.refs.famFiles.map(pathKey));
    obj.crossing = classifyCrossing(
      ev.attrs.filter((a) => ownFamPaths.has(pathKey(a.source))),
    );
    obj.type = obj.crossing.label;
    obj.businessCode = pick(ev.attrs, ["CODE"]);
    obj.name =
      obj.crossing.name ??
      `${obj.crossing.label} ${objects.filter((o) => o.kind === "cross").length}`;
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
        const data = parsePointLine(text, mod);
        const pts = data.points.filter(
          (p) =>
            Number.isFinite(p.lon) &&
            Number.isFinite(p.lat) &&
            Math.abs(p.lon) <= 180 &&
            Math.abs(p.lat) <= 90,
        );
        obj.geometry = pts.map((p) => [p.lon, p.lat, p.alt]);
        if (pts.length)
          obj.coordinate ??= [
            pts.reduce((s, p) => s + p.lon, 0) / pts.length,
            pts.reduce((s, p) => s + p.lat, 0) / pts.length,
          ];
        obj.businessCode ??= data.code;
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

import {
  attachmentReasons,
  attachmentStatus,
  crossingReader,
} from "./inventoryRecognition.js";
import {
  classifyCrossing,
  crossingTypeId,
  type CrossingFamAttribute,
} from "./crossingClassification.js";
import { isTowerGroup, lineSourceId } from "./entityIdentity.js";
import type { GimGraphNode } from "./gimGraphTypes.js";
import { entity, pathKey } from "./projectSources.js";
import {
  lineChildLookup,
  towerMemberSlots,
  towerSourceMembers,
} from "./lineSourceRelations.js";
import { inventoryCoverage } from "./lineInventoryCoverage.js";
import { cbmBindings } from "./lineSourceBindings.js";
import {
  conductorTypes,
  physicalModels,
  standardType,
  type LineInventoryReader,
  type ModelFacts,
} from "./lineInventorySources.js";
import {
  InventoryRows,
  LineTemplates,
  type LineInventoryEntity,
} from "./lineInventoryRows.js";
export type { LineInventoryReader } from "./lineInventorySources.js";
import {
  lineInventoryVersion,
  type LineInventoryGraph,
} from "./lineInventoryGraph.js";

type Binding = ReturnType<typeof cbmBindings>;
type FamilyReader = (node: GimGraphNode) => Promise<CrossingFamAttribute[]>;
const locationType = (n: GimGraphNode) =>
  n.rawProps.GROUPTYPE?.trim().toUpperCase();
const placementId = (owner: GimGraphNode, slot: string, path: string) =>
  "placement:" + JSON.stringify([pathKey(owner.path), slot, pathKey(path)]);

function familyReader(
  reader: LineInventoryReader,
  bindings: Map<GimGraphNode, Binding>,
  signal?: AbortSignal,
): FamilyReader {
  const cache = new Map<string, CrossingFamAttribute[] | null>();
  return async (node) => {
    const bound = bindings.get(node)!;
    const attributes: CrossingFamAttribute[] = [];
    for (const { path } of bound.families) {
      if (!cache.has(path)) {
        signal?.throwIfAborted();
        let fields = null;
        try {
          fields = await reader.familyFields(path);
        } catch {
          signal?.throwIfAborted();
        }
        cache.set(
          path,
          fields?.map((f) => ({
            source: path,
            raw: f.raw_line,
            key: f.prop_key,
            label: f.display_key ?? undefined,
            value: f.prop_value ?? "",
          })) ?? null,
        );
      }
      const found = cache.get(path);
      if (found) attributes.push(...found);
      else bound.blockedFamilies = true;
    }
    return attributes;
  };
}

class LineInstances {
  readonly claimed = new Set<GimGraphNode>();
  private readonly groups = new Map<GimGraphNode, Set<string>>();
  constructor(
    private readonly rows: InventoryRows,
    private readonly bindings: Map<GimGraphNode, Binding>,
    private readonly models: Map<string, ModelFacts>,
    private readonly templates: LineTemplates,
    private readonly attrs: FamilyReader,
    private readonly code: ReturnType<typeof crossingReader>,
  ) {}
  private modelType = (node: GimGraphNode) => {
    const types = new Set(
      this.bindings
        .get(node)
        ?.models.map(({ path }) => this.models.get(path)?.type)
        .filter(Boolean),
    );
    return types.size > 1 ? "?" : ([...types][0] ?? "");
  };
  private assign(
    e: LineInventoryEntity,
    n: GimGraphNode,
    section = "工程属性",
  ) {
    const b = this.bindings.get(n)!;
    this.rows.bind(e, n.path, b.families, b.blockedFamilies, section);
    this.templates.attach(e, b.models, n.path);
  }
  private placed(
    n: GimGraphNode,
    parent: GimGraphNode,
    field: string,
    expected?: string,
    attachedTo?: string,
  ) {
    this.claimed.add(n);
    const type = this.modelType(n);
    const code = expected && type && expected !== type ? "" : expected || type;
    const target = this.rows.add(
      placementId(parent, field, n.path),
      n.rawProps.NAME || n.name,
      standardType(code),
      "instance",
      n.path,
      null,
      attachedTo ?? null,
    );
    const models = this.bindings.get(n)!.models.map((m) => m.path);
    const types = models.map((path) => this.models.get(path)?.type ?? "");
    target.declaration = { slot: field, types, models, expected };
    if (!target.entityTypeId || !type) {
      const status = attachmentStatus(type, expected, models.length);
      target.recognitionStatus = status;
      if (status === "generic") target.entityTypeId = "line:OTHERS";
      else this.rows.gap(n.path, "DEVICETYPE", attachmentReasons[status]);
    }
    if (attachedTo)
      this.rows.relations.push({
        kind: "attached-to",
        from: target.id,
        to: attachedTo,
      });
    this.assign(target, n);
  }
  async tower(n: GimGraphNode) {
    const tower = this.rows.add(
      lineSourceId("tower", n.path),
      n.rawProps.NAME || n.name,
      "line:TOWER",
      "instance",
      n.path,
    );
    const slots = towerMemberSlots(n),
      members = new Set(towerSourceMembers(n, this.modelType, slots));
    const assigned = new Set<GimGraphNode>(members);
    for (const slot of slots) {
      const child = slot.node;
      if (child) assigned.add(child);
      if (
        !child ||
        slot.ambiguous ||
        entity(child) !== "TOWER_DEVICE" ||
        (slot.role === "tower" && !members.has(child))
      ) {
        this.rows.gap(n.path, slot.field, "塔位子节点的来源或角色未确认");
        if (slot.role === "tower") this.rows.blockedEntityIds.add(tower.id);
      } else if (slot.role !== "tower")
        this.placed(child, n, slot.field, slot.role.toUpperCase(), tower.id);
      if (child) this.claimed.add(child);
    }
    for (const source of [n, ...members]) {
      const values = await this.attrs(source);
      const number = values.find(
        (a) =>
          /^(?:TOWERNUMBER|TOWERNO|TOWERNUM|N0)$/i.test(a.key) &&
          a.value?.trim(),
      );
      if (number?.value && tower.name === (n.rawProps.NAME || n.name))
        tower.name = number.value;
      this.claimed.add(source);
      this.assign(tower, source);
    }
    for (const child of n.children) {
      if (entity(child) === "TOWER_DEVICE" && !assigned.has(child)) {
        this.placed(child, n, "child", undefined, tower.id);
      }
    }
  }
  wireGroup(n: GimGraphNode) {
    // The graph already isolates conflicting CBM slots. Keep every confirmed parent for a shared wire.
    const declared = n.sourceDiagnostics?.some((d) => d.field === "WIRETYPE")
      ? "?"
      : n.rawProps.WIRETYPE?.trim().toUpperCase();
    const childFor = lineChildLookup(n),
      placed = new Set<GimGraphNode>();
    for (const [field, refs] of Object.entries(n.refs.rawRefs)) {
      if (!/^SUBDEVICE\d+$/i.test(field) || refs.length !== 1) continue;
      const child = childFor(refs[0]);
      if (child && entity(child) === "WIRE_DEVICE") {
        this.placed(child, n, field);
        placed.add(child);
      }
    }
    for (const child of n.children) {
      if (entity(child) === "WIRE") {
        const values = this.groups.get(child) ?? new Set<string>();
        if (declared) values.add(declared);
        this.groups.set(child, values);
      } else if (entity(child) === "WIRE_DEVICE" && !placed.has(child))
        this.placed(child, n, "child");
    }
  }
  async leaf(n: GimGraphNode) {
    if (this.claimed.has(n) || isTowerGroup(n)) return;
    const kind = entity(n);
    if (kind === "CROSS") {
      const family = classifyCrossing(await this.attrs(n));
      const c = await this.code(n, family);
      const e = this.rows.add(
        lineSourceId("cross", n.path),
        c.name ?? c.label,
        crossingTypeId(c),
        "instance",
        n.path,
      );
      e.crossing = c;
      if (c.feature?.conflict)
        this.rows.gap(n.path, "CODE", "地物代码与属性证据冲突");
      if (!e.entityTypeId)
        this.rows.gap(n.path, "BASEFAMILY", "跨越物属性未能唯一识别类型");
      this.assign(e, n, "地物属性");
      return;
    }
    if (kind === "WIRE") {
      const types = new Set(this.groups.get(n));
      for (const code of [
        n.rawProps.WIRETYPE?.trim().toUpperCase(),
        this.modelType(n),
      ])
        if (code && code !== "WIRE") types.add(code);
      const code = [...types][0];
      const type =
        types.size === 1 &&
        conductorTypes.has(code) &&
        !n.sourceDiagnostics?.some((d) => d.field === "WIRETYPE")
          ? "line:" + code
          : null;
      const e = this.rows.add(
        lineSourceId("wire", n.path),
        n.rawProps.NAME || n.name,
        type,
        "instance",
        n.path,
      );
      if (!type) this.rows.gap(n.path, "WIRETYPE", "导线类型缺失或来源冲突");
      this.assign(e, n);
    } else if (
      !/^F[1-4]SYSTEM$/.test(kind) &&
      (this.bindings.get(n)!.models.length ||
        /^(?:TOWER|WIRE)_DEVICE$/.test(kind))
    ) {
      this.placed(n, n, "self");
    } else if (this.bindings.get(n)!.models.length) {
      this.rows.gap(n.path, "OBJECTMODELPOINTER", "物理模型的实例归属未确认");
    } else if (
      !/^(?:F[1-4]SYSTEM|PROJECT)$/.test(kind) &&
      n.path &&
      !/(?:^|[\\/])project\.cbm$/i.test(n.path)
    ) {
      this.rows.gap(n.path, "ENTITYNAME", "线路对象角色未确认");
    }
  }
}

/** Coordinate-free engineering inventory. Only declarations reachable from the CBM graph are placed. */
export async function lineInventory(
  graph: LineInventoryGraph,
  reader: LineInventoryReader,
  signal?: AbortSignal,
) {
  const rows = new InventoryRows(),
    bindings = new Map<GimGraphNode, Binding>(),
    roots = new Set<string>();
  if (!graph.root || !/(?:^|[\\/])project\.cbm$/i.test(graph.root.path))
    rows.gap(graph.root?.path ?? "project.cbm", "SUBSYSTEM", "工程入口未确认");
  const reachablePaths = new Set(Array.from(graph.nodesByPath.keys(), pathKey));
  for (const path of graph.filesByType.cbm)
    if (!reachablePaths.has(pathKey(path)))
      rows.gap(path, "CBM", "工程入口未能关联此 CBM");
  for (const n of graph.nodesByPath.values()) {
    signal?.throwIfAborted();
    inventoryCoverage(n, reader.resolve, rows);
    const b = cbmBindings(n, reader.resolve, rows.gap);
    bindings.set(n, b);
    for (const edge of b.models) roots.add(edge.path);
  }
  const models = await physicalModels(roots, reader, rows.gap, signal);
  const templates = new LineTemplates(models, rows),
    instances = new LineInstances(
      rows,
      bindings,
      models,
      templates,
      familyReader(reader, bindings, signal),
      crossingReader(reader, bindings, models, signal),
    );
  for (const n of bindings.keys()) {
    signal?.throwIfAborted();
    if (isTowerGroup(n)) await instances.tower(n);
    else if (entity(n) === "F4SYSTEM" && locationType(n) === "WIRE")
      instances.wireGroup(n);
  }
  for (const n of bindings.keys()) {
    signal?.throwIfAborted();
    await instances.leaf(n);
  }
  templates.finish();
  const hierarchy = {
    root: { path: graph.root?.path },
    nodes: [...bindings.keys()].map((n) => ({
      path: n.path,
      name: n.name,
      classifyName: n.classifyName,
      entityName: n.entityName,
      rawProps: { NAME: n.rawProps.NAME },
      children: n.children.map((c) => ({ path: c.path })),
      refs: { devFiles: n.refs.devFiles, wireFiles: n.refs.wireFiles },
    })),
  };
  return {
    recognitionVersion: lineInventoryVersion,
    hierarchy,
    entities: [...rows.entities.values()],
    families: rows.families,
    relations: rows.relations,
    blockedEntityIds: [...rows.blockedEntityIds],
    pending: [...rows.pending.values()],
    complete: rows.pending.size === 0,
    ifcPaths: [],
  };
}

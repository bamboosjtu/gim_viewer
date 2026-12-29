import type { SourceRecord } from "../shared/sourceRecord.js";
import type { EngineeringQuery } from "./query.js";

/** Structural input. Keep the actual node reference: paths and grid IDs may repeat. */
interface TopologyNode {
  tag: string;
  gridId: string;
  name: string;
  desc: string;
  children: readonly TopologyNode[];
  attributes: Readonly<Record<string, string>>;
  parameters?: readonly { name: string; value: string }[];
  virtual?: boolean;
  groupGridId?: string;
}
interface Link {
  node: TopologyNode;
  bay?: TopologyNode;
  sourceId: string;
  via: "direct" | "group" | "parent";
  ambiguous: boolean;
}
const namespaces = new Map([
  ["三维设计模型编码", "model"],
  ["电网工程标识系统编码", "model"],
  ["GRIDIDENTIFICATIONSYSTEMCODE", "model"],
  ["设备编码", "model"],
  ["实物ID", "asset"],
  ["对象GUID", "guid"],
  ["GIM对象GUID", "guid"],
]);

function key(label: string, value: string) {
  const ns =
    namespaces.get(label) ??
    (/[a-z]/.test(label) ? namespaces.get(label.toUpperCase()) : undefined);
  if (!ns) return;
  const v = value.trim();
  if (!v || /^(?:0+|\/|--?|-100|NULL\d*|无|软件自动生成|其他|&.*)$/i.test(v))
    return;
  return ns + ":" + (ns === "guid" ? v.toLowerCase() : v);
}
function add<T, K>(map: Map<K, T[]>, id: K, item: T) {
  const items = map.get(id);
  if (items) items.push(item);
  else map.set(id, [item]);
}
function sourceIndex(records: readonly SourceRecord[]) {
  const index = new Map<string, Set<string>>();
  for (const record of records) {
    if (record.attributeOnly || record.track !== "dev") continue;
    for (const property of record.properties) {
      for (const field of property.keys ?? []) {
        const k = key(field, property.value);
        if (!k) continue;
        let ids = index.get(k);
        if (!ids) index.set(k, (ids = new Set()));
        ids.add(record.id);
      }
    }
  }
  return index;
}

function nodeKeys(node: TopologyNode) {
  const keys = new Set<string>();
  for (const field of node.parameters ?? []) {
    const k = key(field.name, field.value);
    if (k) keys.add(k);
  }
  const grid = key("三维设计模型编码", node.gridId);
  if (grid) keys.add(grid);
  return keys;
}

// Independently resolved keys must agree. A repeated equipment code may
// be disambiguated by an instance GUID. No prefix or label joins.
function matchingSources(
  keys: Set<string>,
  index: ReturnType<typeof sourceIndex>,
) {
  let hits: string[] | undefined;
  for (const k of keys) {
    const ids = index.get(k);
    if (!ids) continue;
    hits = hits ? hits.filter((id) => ids.has(id)) : [...ids];
  }
  return hits;
}

/** Build on first navigation only. The topology never changes the physical partition. */
export class LogicalAssemblyIndex {
  private readonly byNode = new Map<TopologyNode, Link[]>();
  private readonly byGrid = new Map<string, TopologyNode[]>();
  private readonly bySource = new Map<string, Link[]>();
  private readonly blocked = new Set<TopologyNode>();
  constructor(
    private readonly query: EngineeringQuery,
    records: readonly SourceRecord[],
    root: TopologyNode,
  ) {
    const index = sourceIndex(records);
    const groupEdges = new Map<TopologyNode, Set<string>>();
    const visit = (node: TopologyNode, bay?: TopologyNode, group?: string) => {
      if (node.gridId) add(this.byGrid, node.gridId, node);
      if (node.tag === "Bay") {
        bay = node;
        this.connectBay(index, groupEdges, bay, node.groupGridId);
      }
      if (node.tag === "Group") group = node.gridId;
      if (node.virtual || /^(true|1)$/i.test(node.attributes.virtual ?? "")) {
        this.blocked.add(node);
        if (bay && node.tag === "ConductingEquipment")
          this.connectBay(
            index,
            groupEdges,
            bay,
            node.groupGridId || node.attributes.groupId || group,
          );
        return;
      }
      if (["ConductingEquipment", "SubEquipment", "Group"].includes(node.tag))
        this.connect(index, node, bay, group);
      for (const child of node.children) visit(child, bay, group);
    };
    visit(root);
  }
  /** A virtual symbol has no physical target. Its explicit group reference
   * can still connect the containing Bay to the assembly, once per occurrence. */
  private connectBay(
    index: ReturnType<typeof sourceIndex>,
    edges: Map<TopologyNode, Set<string>>,
    bay: TopologyNode,
    groupId?: string,
  ) {
    const groupKey = groupId && key("三维设计模型编码", groupId);
    const ids = groupKey && index.get(groupKey);
    if (!ids) return;
    let seen = edges.get(bay);
    if (!seen) edges.set(bay, (seen = new Set()));
    for (const sourceId of ids) {
      if (seen.has(sourceId)) continue;
      seen.add(sourceId);
      const link: Link = {
        node: bay,
        bay,
        sourceId,
        via: "group",
        ambiguous: ids.size > 1,
      };
      add(this.byNode, bay, link);
      add(this.bySource, sourceId, link);
    }
  }
  private connect(
    index: ReturnType<typeof sourceIndex>,
    node: TopologyNode,
    bay?: TopologyNode,
    group?: string,
  ) {
    const direct = matchingSources(nodeKeys(node), index);
    if (direct?.length === 0) {
      this.blocked.add(node);
      return;
    }
    const groupId =
      node.groupGridId || node.attributes.groupId || group || bay?.groupGridId;
    const groupKey = groupId && key("三维设计模型编码", groupId);
    const ids =
      direct ??
      (groupKey && node.tag === "ConductingEquipment"
        ? [...(index.get(groupKey) ?? [])]
        : []);
    for (const sourceId of ids) {
      const link: Link = {
        node,
        bay,
        sourceId,
        via: direct ? "direct" : "group",
        ambiguous: ids.length > 1,
      };
      add(this.byNode, node, link);
      if (bay) add(this.byNode, bay, link);
      add(this.bySource, sourceId, link);
    }
  }
  /** A Bay lists its physical targets. An ID-only click may have several candidates. */
  targets(input: TopologyNode | string): readonly Link[] {
    if (typeof input !== "string") return this.byNode.get(input) ?? [];
    return (this.byGrid.get(input) ?? []).flatMap(
      (n) => this.byNode.get(n) ?? [],
    );
  }
  /** Do not bypass virtual placeholders or contradictory keys through a legacy CBM alias. */
  blocksFallback(input: TopologyNode | string): boolean {
    return typeof input === "string"
      ? !!this.byGrid.get(input)?.some((n) => this.blocked.has(n))
      : this.blocked.has(input);
  }
  forSource(sourceId: string): readonly Link[] {
    const direct = this.bySource.get(sourceId);
    if (direct) return direct;
    const owner = this.query.memberships.get(sourceId)?.ownerId;
    if (!owner) return [];
    const tree = this.query.tree(owner);
    let cursor = tree.nodes.get(sourceId)?.parentSourceId;
    while (cursor) {
      const links = this.bySource.get(cursor);
      if (links) return links.map((link) => ({ ...link, via: "parent" }));
      cursor = tree.nodes.get(cursor)?.parentSourceId;
    }
    return [];
  }
  forOwner(ownerId: string): readonly Link[] {
    return this.query
      .members(ownerId)
      .flatMap((m) => this.bySource.get(m.sourceId) ?? []);
  }
}

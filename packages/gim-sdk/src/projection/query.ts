import { categoryLabel } from "../semantic/catalog/catalogLabels.js";
import type {
  EngineeringSnapshot,
  SourceMembership,
} from "../semantic/types.js";

export interface SemanticTreeNode {
  member: SourceMembership;
  parentSourceId?: string;
  children: readonly string[];
}
export interface SemanticTree {
  roots: readonly string[];
  nodes: ReadonlyMap<string, SemanticTreeNode>;
  /** Invalid parent links omitted from the projection. */
  cyclicParentSourceIds?: readonly string[];
}

/** Read-only indexes over established facts. Queries never reinterpret evidence. */
export class EngineeringQuery {
  /** Projected choices retain the original target IDs. Pending references
   * are selectable in a tree but never enter the published validation list. */
  static browseEntities(
    snapshot: EngineeringSnapshot,
  ): EngineeringSnapshot["entities"] {
    const entities = snapshot.entities.map((e) =>
      e.browseClass || e.browseName
        ? {
            ...e,
            name: e.browseName ?? e.name,
            category: e.browseClass?.category ?? e.category,
            classificationStatus: e.browseClass
              ? ("candidate" as const)
              : e.classificationStatus,
          }
        : e,
    );
    for (const group of snapshot.pending) {
      const hint = group.browseClass;
      if (!hint) continue;
      entities.push({
        id: group.id,
        name: group.name || hint.label,
        sourceIds: group.sourceIds,
        category: hint.category,
        recognitionCode: "U-OBJECT",
        kind: "whole",
        classificationState: "unknown",
        classificationConflicts: 0,
        classificationStatus: "candidate",
        boundaryStatus: "candidate",
        boundaryEvidence: group.reason,
        browseClass: hint,
      });
    }
    return entities;
  }
  readonly entities: ReadonlyMap<
    string,
    EngineeringSnapshot["entities"][number]
  >;
  readonly pending: ReadonlyMap<string, EngineeringSnapshot["pending"][number]>;
  readonly memberships: ReadonlyMap<string, SourceMembership>;
  private readonly byOwner = new Map<string, SourceMembership[]>();
  private readonly externalChildren = new Map<string, SourceMembership[]>();
  private readonly trees = new Map<string, SemanticTree>();
  constructor(readonly snapshot: EngineeringSnapshot) {
    this.entities = new Map(
      snapshot.entities.map((entity) => [entity.id, entity]),
    );
    this.pending = new Map(snapshot.pending.map((item) => [item.id, item]));
    this.memberships = new Map(
      snapshot.memberships.map((member) => [member.sourceId, member]),
    );
    for (const member of snapshot.memberships) {
      const parent = member.parentPartId;
      if (parent && this.memberships.get(parent)?.ownerId !== member.ownerId) {
        const children = this.externalChildren.get(parent) ?? [];
        children.push(member);
        this.externalChildren.set(parent, children);
      }
      if (member.ownerId) {
        const rows = this.byOwner.get(member.ownerId) ?? [];
        rows.push(member);
        this.byOwner.set(member.ownerId, rows);
      }
    }
  }
  /** Direct assembly links across boundaries. Not members of the parent's whole. */
  attached(sourceId: string): readonly SourceMembership[] {
    return this.externalChildren.get(sourceId) ?? [];
  }
  members(ownerId: string): readonly SourceMembership[] {
    return this.byOwner.get(ownerId) ?? [];
  }
  tree(ownerId: string): SemanticTree {
    const previous = this.trees.get(ownerId);
    if (previous) return previous;
    const nodes = new Map<string, SemanticTreeNode & { children: string[] }>(),
      roots: string[] = [];
    for (const member of this.members(ownerId))
      nodes.set(member.sourceId, { member, children: [] });
    const checked = new Set<string>(),
      cut = new Set<string>();
    for (const sourceId of nodes.keys()) {
      const branch = new Set<string>();
      let cursor: string | undefined = sourceId;
      while (cursor && nodes.has(cursor) && !checked.has(cursor)) {
        if (branch.has(cursor)) {
          cut.add(cursor);
          break;
        }
        branch.add(cursor);
        cursor = nodes.get(cursor)?.member.parentPartId;
      }
      for (const id of branch) checked.add(id);
    }
    for (const [sourceId, node] of nodes) {
      const parent =
        !cut.has(sourceId) && node.member.parentPartId
          ? nodes.get(node.member.parentPartId)
          : undefined;
      if (parent) {
        node.parentSourceId = parent.member.sourceId;
        parent.children.push(sourceId);
      } else roots.push(sourceId);
    }
    const tree = {
      roots,
      nodes,
      ...(cut.size ? { cyclicParentSourceIds: [...cut] } : {}),
    };
    this.trees.set(ownerId, tree);
    return tree;
  }
}
const queries = new WeakMap<EngineeringSnapshot, EngineeringQuery>();
/** Snapshot identity includes the source revision; replacement builds new indexes. */
export function engineeringQuery(
  snapshot: EngineeringSnapshot,
): EngineeringQuery {
  let query = queries.get(snapshot);
  if (!query) {
    query = new EngineeringQuery(snapshot);
    queries.set(snapshot, query);
  }
  return query;
}

/** Only leaf captions include a placement. Templates use the shared name. */
export function entityPlacementTitle(
  entity: EngineeringSnapshot["entities"][number],
) {
  const name = entity.name || categoryLabel(entity.category);
  return entity.placementLabel ? name + " · " + entity.placementLabel : name;
}

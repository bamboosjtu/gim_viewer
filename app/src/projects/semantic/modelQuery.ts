import type {
  Detail,
  MobileModel,
  MobileModelInput,
  MobileSummary,
  Row,
  View,
} from "./modelTypes";

/** These structural fields are common to the actual SDK inventory/composition/source nodes. */
export interface NavNode {
  key: string;
  title: string;
  children: string[];
  parent?: string;
  targetId?: string;
  sourceId?: string;
  documentPath?: string;
  entityCount?: number;
}
export interface MobileTree {
  root: string;
  nodes: ReadonlyMap<string, NavNode>;
  search?: readonly { key: string; text: string }[];
}

export function checkModelSignal(signal: AbortSignal) {
  if (signal.aborted) throw new DOMException("工程已关闭", "AbortError");
}

export async function cachedDomain<T>(
  input: MobileModelInput,
  domain: string,
  identity: string,
  accepts: (item: unknown) => item is T,
  build: () => T | Promise<T>,
  cacheable: (value: T) => boolean,
): Promise<T> {
  checkModelSignal(input.signal);
  const cached = await input.cache
    ?.load(domain, identity)
    .catch(() => undefined);
  checkModelSignal(input.signal);
  if (accepts(cached)) return cached;
  const result = await build();
  checkModelSignal(input.signal);
  if (input.cache && cacheable(result)) {
    await input.cache.save(domain, identity, result).catch(() => undefined);
    checkModelSignal(input.signal);
  }
  return result;
}

function row(node: NavNode): Row {
  return {
    key: node.key,
    title: node.title,
    hasChildren: node.children.length > 0,
    sourceId: node.sourceId,
    entityId: node.targetId,
    parentKey: node.parent,
  };
}

export function queryTrees(
  summary: MobileSummary,
  trees: Partial<Record<View, MobileTree>>,
  detail: (view: View, node: NavNode) => Promise<Detail> | Detail,
): MobileModel {
  return {
    summary,
    roots(view) {
      const tree = trees[view],
        root = tree?.nodes.get(tree.root);
      return root ? [row(root)] : [];
    },
    children(view, key) {
      const tree = trees[view],
        parent = tree?.nodes.get(key);
      if (!tree || !parent) return [];
      return parent.children.flatMap((child) => {
        const found = tree.nodes.get(child);
        return found ? [row(found)] : [];
      });
    },
    ancestors(view, key) {
      const result: string[] = [];
      const visited = new Set([key]);
      let parent = trees[view]?.nodes.get(key)?.parent;
      while (parent && !visited.has(parent)) {
        visited.add(parent);
        result.push(parent);
        parent = trees[view]?.nodes.get(parent)?.parent;
      }
      return result.reverse();
    },
    search(view, query, limit) {
      const tree = trees[view],
        needle = query.trim().toLowerCase(),
        found: Row[] = [];
      const max = Math.max(0, Math.min(256, Math.floor(limit)));
      if (!tree || !needle || !max) return found;
      if (tree.search) {
        for (const hit of tree.search) {
          if (!hit.text.includes(needle)) continue;
          const node = tree.nodes.get(hit.key);
          if (node) found.push(row(node));
          if (found.length === max) break;
        }
      } else {
        for (const node of tree.nodes.values()) {
          if (node.title.toLowerCase().includes(needle)) found.push(row(node));
          if (found.length === max) break;
        }
      }
      return found;
    },
    async detail(view, key) {
      const node = trees[view]?.nodes.get(key);
      if (!node) throw Error("未找到对应的导航行");
      return detail(view, node);
    },
  };
}

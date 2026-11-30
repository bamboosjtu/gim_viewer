import { el } from './validationReportDialog.js';
import type { FailedEntity, ValidationHierarchyNode } from '../shared/validationReport.js';

function common(paths: ValidationHierarchyNode[][]) {
  const first = paths[0] ?? [];
  const end = first.findIndex((node, index) => paths.some((path) => path[index] !== node));
  return end < 0 ? first : first.slice(0, end);
}

export class ValidationModelTree {
  private readonly modelNodes;
  private readonly rank;
  private readonly lineage = new Map<string, ValidationHierarchyNode[]>();
  private readonly closed = new Set<string>();
  constructor(nodes: readonly ValidationHierarchyNode[]) {
    this.modelNodes = new Map(nodes.map((node) => [node.id, node]));
    this.rank = new Map(nodes.map((node, i) => [node.id, i]));
  }
  order(entity: FailedEntity) {
    return this.groupPath(entity)
      .map((node) => String(this.rank.get(node.id)).padStart(8, '0'))
      .join('/');
  }
  private path(id: string, trail = new Set<string>()): ValidationHierarchyNode[] {
    if (trail.has(id) || trail.size >= 128) return [];
    const known = this.lineage.get(id);
    if (known) return known;
    const node = this.modelNodes.get(id);
    if (!node) return [];
    trail.add(id);
    const path = [...common(node.parentIds.map((parent) => this.path(parent, trail))), node];
    trail.delete(id);
    this.lineage.set(id, path);
    return path;
  }
  private groupPath(entity: FailedEntity) {
    return common((entity.identity.modelGroupIds ?? []).map((id) => this.path(id)));
  }
  labels(entity: FailedEntity) {
    return [
      ...new Set(
        (entity.identity.modelGroupIds ?? [])
          .map((id) =>
            this.path(id)
              .map((n) => n.label)
              .join(' / '),
          )
          .filter(Boolean),
      ),
    ];
  }
  render(entities: FailedEntity[], entry: (entity: FailedEntity) => HTMLElement) {
    const tree = el('div');
    tree.setAttribute('aria-label', '按 GIM 模型层级排列的问题实体');
    const groups = new Map<string, HTMLDivElement>();
    for (const entity of entities) {
      const paths = this.groupPath(entity);
      const groupsForEntity = paths.length
        ? paths
        : [
            {
              id: 'ungrouped',
              label: this.modelNodes.size ? '多个来源或未挂接的实体' : '实体清单',
              parentIds: [],
            },
          ];
      let parent = tree,
        key = '';
      for (const node of groupsForEntity) {
        key += '/' + node.id;
        const remembered = groups.get(key);
        if (remembered) {
          parent = remembered;
          continue;
        }
        const d = el('details'),
          children = el('div'),
          branch = key;
        d.className = 'validation-tree-branch';
        d.open = !this.closed.has(branch);
        d.ontoggle = () => {
          if (d.open) this.closed.delete(branch);
          else this.closed.add(branch);
        };
        d.append(el('summary', node.label), children);
        parent.append(d);
        groups.set(branch, children);
        parent = children;
      }
      parent.append(entry(entity));
    }
    return tree;
  }
}

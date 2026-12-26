import { type CbmNode, type FileDevEntry } from './types.js';
import { composePlacement } from '@gim/gim-sdk/geometry';
import { type SpatialPlacementKind, type IfcSpatialNode } from '@gim/gim-sdk/source';
import { type SpatialAssetLink, type SpatialPlacementBucket } from './ifcSpatialTypes.js';
import { normalizePath } from './ifcSpatialKeys.js';

export function collectCbmNodes(root: CbmNode | null): CbmNode[] {
  const result: CbmNode[] = [];
  if (!root) return result;
  const walk = (node: CbmNode): void => {
    result.push(node);
    for (const child of node.children) walk(child);
  };
  walk(root);
  return result;
}

/**
 * 计算 CBM 节点可用于定位的有效变换矩阵。
 *
 * 这里不能对所有节点盲目做 parent × local：标准 CBM 的 F4System 矩阵在
 * 真实样本中已经是绝对/父链累积值，重复相乘会把设备移到错误位置。只有
 * `DEV_SUBDEVICE`（路径含 #dev 的虚拟节点）才明确是相对父节点的局部矩阵；
 * 没有自身矩阵的 PARTINDEX 则继承最近的有效父矩阵。这与
 * `modGeometryDiscovery.computeCbmParentTransform` 的几何加载约定一致。
 */
export function buildCbmPlacementMap(root: CbmNode | null): Map<string, number[]> {
  const result = new Map<string, number[]>();
  if (!root) return result;

  const walk = (node: CbmNode, parentEffective: number[] | null): void => {
    const own = parseTransformMatrix(node.transformMatrix);
    let effective: number[] | null = null;
    if (node.entityName === 'DEV_SUBDEVICE') {
      // 虚拟子设备的矩阵来自 DEV.SUBDEVICE，仅代表相对父设备的放置。
      effective = own
        ? parentEffective
          ? composePlacement(parentEffective, own)
          : own
        : parentEffective;
    } else {
      // F4/PARTINDEX 等真实 CBM 文件：有自己的矩阵时视为导出器给出的
      // 累积值；没有矩阵时（典型 PARTINDEX）沿父链继承。
      effective = own ?? parentEffective;
    }
    if (effective) result.set(node.path, effective);
    for (const child of node.children) walk(child, effective);
  };

  walk(root, null);
  return result;
}

export function isAssetNode(node: CbmNode): boolean {
  return (
    node.entityName === 'F4System' ||
    node.entityName === 'PARTINDEX' ||
    node.entityName === 'DEV_SUBDEVICE'
  );
}

function parseTransformMatrix(raw: string): number[] | null {
  if (!raw) return null;
  const values = raw
    .split(/[,\s]+/)
    .filter(Boolean)
    .map(Number);
  return values.length === 16 && values.every(Number.isFinite) ? values : null;
}

export function classifyPlacement(matrix: number[]): SpatialPlacementKind {
  const translated = [12, 13, 14].some((index) => Math.abs(matrix[index]) > 1e-6);
  if (translated) return 'translated';
  const identity = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1].every(
    (value, index) => Math.abs(matrix[index] - value) <= 1e-6,
  );
  return identity ? 'identity' : 'rotated';
}

export function matrixToPosition(matrix: number[]): [number, number, number] {
  return [matrix[12], matrix[13], matrix[14]];
}

/**
 * 选择一个能保持位置可读性、又不会在左树生成数千分组的网格尺寸。
 * GIM 变换坐标在当前样本中以毫米为主；尺寸存原始单位，UI 转为米展示。
 */
function choosePlacementGridSize(links: SpatialAssetLink[]): number {
  const candidates = [5000, 10000, 20000, 50000, 100000];
  for (const gridSize of candidates) {
    const keys = new Set<string>();
    for (const link of links) {
      if (!link.position) continue;
      const [x, y, z] = link.position;
      keys.add(
        `${Math.floor(x / gridSize)}:${Math.floor(y / gridSize)}:${Math.floor(z / gridSize)}`,
      );
      if (keys.size > 128) break;
    }
    if (keys.size <= 128) return gridSize;
  }
  return candidates[candidates.length - 1];
}

export function buildPlacementBuckets(links: SpatialAssetLink[]): SpatialPlacementBucket[] {
  if (links.length === 0) return [];
  const gridSize = choosePlacementGridSize(links);
  const buckets = new Map<string, SpatialPlacementBucket>();
  for (const link of links) {
    if (!link.position) continue;
    const [x, y, z] = link.position;
    const xIndex = Math.floor(x / gridSize);
    const yIndex = Math.floor(y / gridSize);
    const zIndex = Math.floor(z / gridSize);
    const key = `spatial:quality:placement:${gridSize}:${xIndex}:${yIndex}:${zIndex}`;
    const bucket = buckets.get(key);
    if (!bucket) {
      buckets.set(key, {
        key,
        gridSize,
        xIndex,
        yIndex,
        zIndex,
        links: [link],
        minPosition: [x, y, z],
        maxPosition: [x, y, z],
      });
      continue;
    }
    bucket.links.push(link);
    for (let i = 0; i < 3; i++) {
      bucket.minPosition[i] = Math.min(bucket.minPosition[i], link.position[i]);
      bucket.maxPosition[i] = Math.max(bucket.maxPosition[i], link.position[i]);
    }
  }
  return [...buckets.values()].sort(
    (a, b) => a.zIndex - b.zIndex || a.yIndex - b.yIndex || a.xIndex - b.xIndex,
  );
}

interface FileDevRelationIndex {
  byPath: Map<string, FileDevEntry[]>;
  byBasename: Map<string, FileDevEntry[]>;
}

/**
 * 建立 FileDevRelation 的路径索引。
 *
 * 导出器有时写 `foo.cbm`，有时写 `CBM/foo.cbm`，也可能混用反斜杠和大小写。
 * 先按完整规范化路径命中，再按 basename 兜底；basename 冲突时保留全部条目，
 * 由 resolveSourceDesign 合并去重，避免把同名文件静默覆盖。
 */
export function buildFileDevRelationIndex(entries: FileDevEntry[]): FileDevRelationIndex {
  const byPath = new Map<string, FileDevEntry[]>();
  const byBasename = new Map<string, FileDevEntry[]>();
  for (const entry of entries) {
    for (const reference of entry.deviceCbms) {
      const keys = cbmReferenceKeys(reference);
      const pathKey = keys[0];
      const baseKey = keys[keys.length - 1];
      if (pathKey) {
        const list = byPath.get(pathKey) ?? [];
        if (!list.includes(entry)) list.push(entry);
        byPath.set(pathKey, list);
      }
      if (baseKey) {
        const list = byBasename.get(baseKey) ?? [];
        if (!list.includes(entry)) list.push(entry);
        byBasename.set(baseKey, list);
      }
    }
  }
  return { byPath, byBasename };
}

export function resolveSourceDesign(
  cbmPath: string,
  index: FileDevRelationIndex,
): { names: string[]; files: string[] } {
  const keys = cbmReferenceKeys(cbmPath);
  const exact = keys.flatMap((key) => index.byPath.get(key) ?? []);
  const entries =
    exact.length > 0 ? exact : (index.byBasename.get(keys[keys.length - 1] ?? '') ?? []);
  const names = uniqueNonEmpty(entries.map((entry) => entry.ifcName));
  // 仅把真正声明为 IFC 的文件作为 sourceDesignFiles；Bentley 的 DGN 名称已经
  // 由 sourceDesignNames 保留，不能在这里伪造一个 `.ifc` 路径。
  const files = uniqueNonEmpty(
    entries.filter((entry) => /.ifc$/i.test(entry.ifcFile)).map((entry) => entry.ifcFile),
  );
  return { names, files };
}

function uniqueNonEmpty(values: string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const value of values) {
    const trimmed = value.trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(trimmed);
  }
  return result;
}

export function collectNodeObjectKeys(
  nodes: IfcSpatialNode[],
  field: 'directObjectKeys' | 'decompositionObjectKeys' | 'hostObjectKeys' | 'boundaryObjectKeys',
): Set<string> {
  const keys = new Set<string>();
  for (const node of nodes) {
    for (const key of node[field]) keys.add(key);
  }
  return keys;
}

/** 返回完整路径、去掉 CBM 根前缀的路径和 basename（全部小写）。 */
function cbmReferenceKeys(value: string): string[] {
  const normalized = normalizePath(value).replace(/^\/+/, '').replace(/^\.\//, '').toLowerCase();
  if (!normalized) return [];
  const withoutRoot = normalized.replace(/^cbm\//, '');
  const basename = withoutRoot.split('/').pop() || withoutRoot;
  return [...new Set([normalized, withoutRoot, basename])];
}

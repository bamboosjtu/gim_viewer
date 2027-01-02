import type { XmlModDocument } from '../../gim/geometry/xmlModParser.js';
/**
 * 方案 C v2：DEV 粒度 → glTF 离线预序列化缓存服务。
 *
 * serializeDevToGlb 由 DEV LOD 模板编译在首次打开时逐 DEV 调用：
 * 序列化 → 落盘 → 逐 CBM 实例渲染一体化。
 * 二次打开时可直接用 GLTFLoader 加载 .glb，跳过全部 XML 解析。
 *
 * 关键设计（当前 DEV 粒度缓存契约见 docs/architecture/dev-geometry.md）：
 * - 按 DEV 文件粒度缓存（非按 MOD 文件粒度）
 *   理由：DEV 粒度大幅减少加载次数（5982 → 数百）
 * - 超大型 DEV 可按装配子树并行编译，但合并后仍是一个 DEV 模板；拆分部分
 *   没有独立缓存身份
 * - MOD 烘焙内部 transform；重复 STL 保留矩阵节点并共享来源缓冲
 * - CBM 累积矩阵运行时应用（同一 DEV 可被多 CBM 引用）
 * - 数学等价性：两次 applyPlacementTransformToSceneUnits（各 ×0.001）
 *   等价于一次完整应用（CBM × DEV × PHM，×0.001）
 *
 * 缓存以源身份、DEV 路径和表示级别为键，见 device-lod 模板存储。
 * 版本化：通过 GEOMETRY_CACHE_VERSION 失效
 *
 * 关联文档：docs/architecture/dev-geometry.md、docs/desktop/spec.md
 */

import * as THREE from 'three';
import { GLTFExporter } from 'three/examples/jsm/exporters/GLTFExporter.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import {
  discoverGeometriesFromDevPath,
  type DiscoveredGeometries,
  type DiscoveredModGeometry,
  type DiscoveredStlGeometry,
} from './modGeometryDiscovery.js';
import { getFileEntryResolver } from '../../gim/entryResolver.js';
import { DEBUG_GIM_CACHE } from '../../config/debug.js';
import { debugLog, logger } from '../../utils/logger.js';
import { getFileByPath } from '../../gim/fileLookup.js';
import {
  hasRenderableGeometry,
  invalidGeometryBounds,
  invalidGeometryExtent,
  GEOMETRY_MAX_EXTENT_M,
} from '../../geometry-compiler/geometryBounds.js';
import {
  disposeXmlModGroup,
  XML_MOD_GEOMETRY_DIAGNOSTICS_KEY,
  type XmlModGeometryDiagnostics,
} from '../../geometry-compiler/xmlModLoader.js';
import type { GeometryDiagnosticReason } from '../../gim/geometry/geometryDiagnostics.js';

const IDENTITY_MATRIX = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

/** One compiled DEV result is never larger than this. Split parts are bounded
 * by the same ceiling before the merged template is accepted. */
export const DEV_GLB_MAX_BYTES = 128 * 1024 * 1024;
export const DEV_SPLIT_MAX_INPUT_BYTES = 64 * 1024 * 1024;
/** Assembly-subtree split gate. Normal DEV templates stay one compile task. */
export const DEV_SPLIT_MIN_EDGES = 12;
export const DEV_SPLIT_MIN_BYTES = 6 * 1024 * 1024;
export const DEV_SPLIT_MAX_PARTS = 4;

export type DevGlbSerializationStatus = 'complete' | 'partial' | 'empty' | 'unsupported';

export interface DevGlbSerializationDiagnostics {
  dependencyFailures?: DiscoveredGeometries['dependencyFailures'];
  sourceDiagnostics?: import('../../gim/sourceDocument.js').SourceDiagnostic[];
  status: DevGlbSerializationStatus;
  discoveredModCount: number;
  discoveredStlCount: number;
  renderableModCount: number;
  renderableStlCount: number;
  emptySourceCount: number;
  unsupportedSourceCount: number;
  partialSourceCount: number;
  unsupportedPrimitiveTypeCounts: Record<string, number>;
  previewShapes?: string[];
  reason?: GeometryDiagnosticReason;
  failedVisibleRootCount?: number;
  failedVisibleRoots?: {
    modPath: string;
    rootId: number;
    dependencies: { id: number; reason: string }[];
  }[];
  simplifiedBooleans?: number;
  representationPolicy?: 'outline' | 'detailed';
  approximatedBooleans?: Record<'Union' | 'Difference' | 'Intersection', number>;
  omittedSmallParts?: number;
  omittedMaxExtentMm?: number;
}

function appendSourceDiagnostics(
  target: DevGlbSerializationDiagnostics,
  source: DevGlbSerializationDiagnostics['sourceDiagnostics'],
): void {
  if (!source?.length) return;
  const rows = (target.sourceDiagnostics ??= []);
  rows.push(...source.slice(0, Math.max(0, 64 - rows.length)));
}

export interface DevGlbSerializationResult {
  directParts?: import('../../geometry-compiler/station/deviceBatch.js').DeviceSlice[];
  /** Computed by the owning Worker before transferring the result. */
  sha256?: string;
  status: DevGlbSerializationStatus;
  bytes: Uint8Array | null;
  diagnostics: DevGlbSerializationDiagnostics;
  /** A real omitted outline candidate. Split parts report it but never add
   * their own silhouette; the DEV owner decides once after all parts finish. */
  smallFallback?: { referencePath: string; extent: number };
  /** Present only when the compiler asks the pool to split a very large DEV.
   * Split parts are merged back into one template before caching. */
  plan?: DevGeometryCompilePlan;
}

/** A balanced group of real assembly-subtree leaves. `referencePaths` identify
 * the discovered MOD/STL occurrences without inventing a second template
 * identity. */
export interface DevGeometryPart {
  key: string;
  referencePaths: string[];
  /** One large MOD can be divided by its visible root ordinals. */
  rootSlice?: { index: number; total: number };
  modCount: number;
  stlCount: number;
  estimatedBytes: number;
  /** Repeated occurrences count even when they reuse one source file. */
  estimatedInstanceWork: number;
  /** Exact discovered edges for this part. A part can compile without walking
   * the whole DEV/PHM graph again; identity stays the source DEV template. */
  mods: DiscoveredModGeometry[];
  stls: DiscoveredStlGeometry[];
}

export interface DevGeometryCompilePlan {
  /** Assembly issues belong to the parent, not to each partition. */
  issues?: AssemblyIssues;
  canonicalDevPath: string;
  parts: DevGeometryPart[];
  modCount: number;
  stlCount: number;
  estimatedBytes: number;
  estimatedInstanceWork: number;
}

export interface DevCompilationAnalysis {
  canonicalDevPath: string;
  discovered: DiscoveredGeometries;
  plan: DevGeometryCompilePlan | null;
}

type GeometryEdge = DiscoveredModGeometry | DiscoveredStlGeometry;
const edgeReference = (edge: GeometryEdge): string => edge.referencePath || edge.instanceKey;
const edgeFile = (edge: GeometryEdge): string => ('modPath' in edge ? edge.modPath : edge.stlPath);

/** Unique referenced file bytes estimate parsing cost. Repeated instances of
 * one MOD count once here and separately in estimateInstanceWork(). */
function estimateEdgeBytes(edges: readonly GeometryEdge[], files: Map<string, File>): number {
  const paths = new Set<string>();
  let total = 0;
  for (const edge of edges) {
    const path = edgeFile(edge);
    if (paths.has(path)) continue;
    paths.add(path);
    total += Math.max(0, getFileByPath(files, path)?.size ?? 0);
  }
  return total;
}
function estimateInstanceWork(edges: readonly GeometryEdge[], files: Map<string, File>): number {
  return edges.reduce(
    (total, edge) =>
      total +
      Math.max(
        16 * 1024,
        Math.min(2 * 1024 * 1024, getFileByPath(files, edgeFile(edge))?.size ?? 0),
      ),
    0,
  );
}
const partWork = (part: DevGeometryPart) => part.estimatedBytes + part.estimatedInstanceWork;

function partFromEdges(
  key: string,
  edges: readonly GeometryEdge[],
  files: Map<string, File>,
): DevGeometryPart {
  return {
    key,
    referencePaths: [...new Set(edges.map(edgeReference))].sort(),
    modCount: edges.filter((edge) => 'modPath' in edge).length,
    stlCount: edges.filter((edge) => 'stlPath' in edge).length,
    estimatedBytes: estimateEdgeBytes(edges, files),
    estimatedInstanceWork: estimateInstanceWork(edges, files),
    mods: edges.filter((edge): edge is DiscoveredModGeometry => 'modPath' in edge),
    stls: edges.filter((edge): edge is DiscoveredStlGeometry => 'stlPath' in edge),
  };
}

/** Keep real assembly subtrees intact while bounding the number of parts. */
function balanceParts(parts: DevGeometryPart[], maxParts: number): DevGeometryPart[] {
  if (parts.length <= maxParts) return parts;
  if (parts.length > 64) {
    // The source may expose thousands of direct children. The adjacent-pair
    // search below is quadratic; coalesce source-order runs in one pass first.
    const target = parts.reduce((sum, part) => sum + partWork(part), 0) / maxParts;
    const runs: DevGeometryPart[][] = [];
    let run: DevGeometryPart[] = [],
      work = 0;
    for (const part of parts) {
      run.push(part);
      work += partWork(part);
      if (work >= target && runs.length < maxParts - 1) {
        runs.push(run);
        run = [];
        work = 0;
      }
    }
    if (run.length) runs.push(run);
    return runs.map((rows) =>
      rows.reduce((left, right) => ({
        key: `${left.key}+${right.key}`,
        referencePaths: [...left.referencePaths, ...right.referencePaths].sort(),
        modCount: left.modCount + right.modCount,
        stlCount: left.stlCount + right.stlCount,
        estimatedBytes: left.estimatedBytes + right.estimatedBytes,
        estimatedInstanceWork: left.estimatedInstanceWork + right.estimatedInstanceWork,
        mods: [...left.mods, ...right.mods],
        stls: [...left.stls, ...right.stls],
      })),
    );
  }
  const list = parts.slice();
  while (list.length > maxParts) {
    let best = -1,
      bestCost = Infinity;
    for (let i = 0; i < list.length - 1; i++) {
      const cost = partWork(list[i]) + partWork(list[i + 1]);
      if (cost < bestCost) {
        bestCost = cost;
        best = i;
      }
    }
    const [left, right] = [list[best], list[best + 1]];
    list.splice(best, 2, {
      key: `${left.key}+${right.key}`,
      referencePaths: [...new Set([...left.referencePaths, ...right.referencePaths])].sort(),
      modCount: left.modCount + right.modCount,
      stlCount: left.stlCount + right.stlCount,
      estimatedBytes: left.estimatedBytes + right.estimatedBytes,
      estimatedInstanceWork: left.estimatedInstanceWork + right.estimatedInstanceWork,
      mods: [...left.mods, ...right.mods],
      stls: [...left.stls, ...right.stls],
    });
  }
  return list;
}

/**
 * Decide whether a DEV is large enough to compile by assembly subtree.
 * Grouping starts at the real `solid:` / `sub:` edge, then descends into PHM
 * segments. A single dense PHM has no intermediate subtree node, so its
 * leaves are chunked in source order as the documented MOD-task fallback.
 */
export function buildDevCompilePlan(
  discovered: DiscoveredGeometries,
  files: Map<string, File>,
  maxParts = DEV_SPLIT_MAX_PARTS,
  canonicalDevPath = '',
): DevGeometryCompilePlan | null {
  const edges: GeometryEdge[] = [...discovered.mods, ...discovered.stls];
  const estimatedBytes = estimateEdgeBytes(edges, files);
  const estimatedInstanceWork = estimateInstanceWork(edges, files);
  const stlPaths = new Set(discovered.stls.map((edge) => edge.stlPath));
  const expandedStlBytes = discovered.stls.reduce(
    (total, edge) =>
      total + (Math.max(0, (getFileByPath(files, edge.stlPath)?.size ?? 0) - 84) * 72) / 50,
    0,
  );
  // Subtree GLBs cannot share accessors across parts. When their expanded STL
  // data already exceeds merge admission, compile the source-sharing layout
  // directly instead of spawning parts that must be cancelled for fallback.
  // The final result still obeys the same 128 MiB ceiling.
  if (stlPaths.size < discovered.stls.length && expandedStlBytes > DEV_SPLIT_MAX_INPUT_BYTES)
    return null;
  if (edges.length === 1 && discovered.mods.length === 1 && estimatedBytes >= 32 * 1024 * 1024) {
    const total = Math.min(
      Math.max(2, Math.floor(maxParts)),
      Math.max(2, Math.ceil(estimatedBytes / (24 * 1024 * 1024))),
    );
    const parts = Array.from({ length: total }, (_, index) => ({
      ...partFromEdges(`visible-roots:${index}`, edges, files),
      rootSlice: { index, total },
      estimatedBytes: Math.ceil(estimatedBytes / total),
      estimatedInstanceWork: Math.ceil(estimatedInstanceWork / total),
    }));
    return planFor(parts);
  }
  if (edges.length < DEV_SPLIT_MIN_EDGES) return null;
  // Split only when parsing or repeated occurrence/export work can amortize
  // the per-part GLB export and final merge cost.
  if (estimatedBytes < DEV_SPLIT_MIN_BYTES && estimatedInstanceWork < DEV_SPLIT_MIN_BYTES)
    return null;
  const cap = Math.max(2, Math.min(DEV_SPLIT_MAX_PARTS, Math.floor(maxParts)));
  const segments = (edge: GeometryEdge): string[] => edgeReference(edge).split('/').filter(Boolean);

  const first = new Map<string, GeometryEdge[]>();
  for (const edge of edges) {
    const key = segments(edge)[0] ?? edgeReference(edge);
    const rows = first.get(key) ?? [];
    rows.push(edge);
    first.set(key, rows);
  }
  let parts = balanceParts(
    [...first]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, rows]) => partFromEdges(key, rows, files)),
    cap,
  );
  // Repeatedly split the heaviest *actual* subtree. At capacity merge the two
  // lightest neighboring parts first, then spend the freed slot on that subtree.
  for (let attempts = 0; attempts < cap * 4; attempts++) {
    const total = parts.reduce((sum, part) => sum + partWork(part), 0);
    const largest = [...parts].sort((a, b) => partWork(b) - partWork(a))[0];
    if (
      !largest ||
      largest.referencePaths.length < 2 ||
      (parts.length > 1 && partWork(largest) <= (total / cap) * 1.5)
    )
      break;
    const refs = new Map<string, GeometryEdge[]>();
    for (const edge of [...largest.mods, ...largest.stls]) {
      const key = edgeReference(edge),
        rows = refs.get(key) ?? [];
      rows.push(edge);
      refs.set(key, rows);
    }
    if (refs.size < 2) break; // one indivisible source occurrence
    const depth = largest.key.split('/').filter(Boolean).length;
    const branches = new Map<string, GeometryEdge[]>();
    for (const [, rows] of refs) {
      const key = segments(rows[0])[depth] ?? '';
      const branch = branches.get(key) ?? [];
      branch.push(...rows);
      branches.set(key, branch);
    }
    let children: DevGeometryPart[];
    if (branches.size >= 2 && branches.size <= cap && !branches.has(''))
      children = [...branches]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, rows]) => partFromEdges(`${largest.key}/${key}`, rows, files));
    else {
      // No deeper assembly node: balance atomic MOD/STL occurrence references.
      const atomic = [...refs].sort(([a], [b]) => a.localeCompare(b));
      const target = partWork(largest) / 2;
      let sum = 0,
        splitAt = 0;
      for (let i = 0; i < atomic.length - 1; i++) {
        sum += partWork(partFromEdges(atomic[i][0], atomic[i][1], files));
        splitAt = i + 1;
        if (sum >= target) break;
      }
      const left = atomic.slice(0, splitAt).flatMap(([, rows]) => rows),
        right = atomic.slice(splitAt).flatMap(([, rows]) => rows);
      children = [
        partFromEdges(`${largest.key}/mod-task:0`, left, files),
        partFromEdges(`${largest.key}/mod-task:1`, right, files),
      ];
    }
    if (children.length < 2) break;
    const next = parts.filter((part) => part !== largest).concat(children);
    parts = balanceParts(next, cap);
  }
  parts = parts.filter((part) => part.referencePaths.length > 0);
  if (parts.length < 2) return null;
  return planFor(parts);

  function planFor(parts: DevGeometryPart[]): DevGeometryCompilePlan {
    const { sourceDiagnostics, dependencyFailures } = discovered;
    return {
      canonicalDevPath,
      parts,
      estimatedBytes,
      estimatedInstanceWork,
      modCount: discovered.mods.length,
      stlCount: discovered.stls.length,
      issues: { sourceDiagnostics, dependencyFailures },
    };
  }
}

/** Canonicalize and discover once. The caller can then either split the work or
 * serialize the already-discovered edges without traversing DEV/PHM twice. */
export async function analyzeDevCompilation(
  devPath: string,
  files: Map<string, File>,
  options: { discovery?: import('./modGeometryDiscovery.js').GeometryDiscoveryOptions } = {},
): Promise<DevCompilationAnalysis> {
  const normalizedDevPath = devPath.replace(/\\/g, '/');
  const canonicalDevPath = getFileEntryResolver(files)(normalizedDevPath) ?? normalizedDevPath;
  if (!getFileByPath(files, canonicalDevPath)) {
    throw MissingDevDependencyError.forPath(canonicalDevPath, canonicalDevPath, 'DEV');
  }
  const discovered = await discoverGeometriesFromDevPath(
    canonicalDevPath,
    files,
    IDENTITY_MATRIX.slice(),
    { ...options.discovery, strictDependencies: true },
  );
  return {
    canonicalDevPath,
    discovered,
    plan: buildDevCompilePlan(discovered, files, DEV_SPLIT_MAX_PARTS, canonicalDevPath),
  };
}

export { InvalidDevGeometryError } from '../../gim/geometry/sourceGeometryError.js';
import { InvalidDevGeometryError } from '../../gim/geometry/sourceGeometryError.js';
import {
  MissingDevDependencyError,
  dependencyError,
  recordDependencyFailure,
} from '../../gim/geometry/sourceGeometryError.js';

/** 单例 GLTFLoader（内部无状态，可安全复用） */
let _gltfLoader: GLTFLoader | null = null;
function getGltfLoader(): GLTFLoader {
  if (!_gltfLoader) _gltfLoader = new GLTFLoader();
  return _gltfLoader;
}

type AssemblyIssues = Pick<DiscoveredGeometries, 'sourceDiagnostics' | 'dependencyFailures'>;

function selectEdges(
  source: DiscoveredGeometries,
  paths?: readonly string[],
): DiscoveredGeometries {
  if (!paths) return source;
  const allowed = new Set(paths);
  return {
    ...source,
    mods: source.mods.filter((edge) => allowed.has(edgeReference(edge))),
    stls: source.stls.filter((edge) => allowed.has(edgeReference(edge))),
  };
}

function initialDiagnostics(source: DiscoveredGeometries): DevGlbSerializationDiagnostics {
  const diagnostics: DevGlbSerializationDiagnostics = {
    status: 'empty',
    discoveredModCount: source.mods.length,
    discoveredStlCount: source.stls.length,
    renderableModCount: 0,
    renderableStlCount: 0,
    emptySourceCount: 0,
    unsupportedSourceCount: 0,
    partialSourceCount: 0,
    unsupportedPrimitiveTypeCounts: {},
  };
  appendIssues(diagnostics, source);
  return diagnostics;
}

function appendIssues(target: DevGlbSerializationDiagnostics, issues: AssemblyIssues) {
  appendSourceDiagnostics(target, issues.sourceDiagnostics);
  if (issues.dependencyFailures?.length) {
    const rows = (target.dependencyFailures ??= []);
    rows.push(...issues.dependencyFailures.slice(0, Math.max(0, 64 - rows.length)));
  }
}

function applyIssues(diagnostics: DevGlbSerializationDiagnostics) {
  const failure = diagnostics.dependencyFailures?.[0];
  if (failure) diagnostics.reason = failure.reason;
  else if (diagnostics.sourceDiagnostics?.length) diagnostics.reason = 'source-invalid';
  if (failure || diagnostics.sourceDiagnostics?.length) diagnostics.status = 'partial';
}

function rejectedEdges(discovered: DiscoveredGeometries, rejected: ReadonlyMap<string, unknown>) {
  const failed = new Map<string, { path: string; kind: 'mod' | 'stl' }>();
  for (const edge of [...discovered.mods, ...discovered.stls]) {
    const ref = edge.referencePath;
    if (!ref || !rejected.has(ref)) continue;
    if (failed.has(ref)) return;
    failed.set(
      ref,
      'modPath' in edge ? { path: edge.modPath, kind: 'mod' } : { path: edge.stlPath, kind: 'stl' },
    );
  }
  return failed.size === rejected.size ? failed : undefined;
}

/** Only retry a rejected multi-source envelope. The first bounds pass already
 * populated the local boxes. Never choose between two valid but distant parts. */
function isolatePrecisionFailures(
  root: THREE.Group,
  discovered: DiscoveredGeometries,
  diagnostics: DevGlbSerializationDiagnostics,
) {
  if (root.children.length < 2) return false;
  const usable = new THREE.Box3();
  const rejected = new Map<string, { child: THREE.Object3D; message: string }>();
  for (const child of root.children) {
    const box = new THREE.Box3().setFromObject(child);
    const message = invalidGeometryBounds(box);
    if (!message) {
      usable.union(box);
      continue;
    }
    const ref: unknown = child.userData.referencePath;
    if (
      !message.startsWith('insufficient-float32-coordinate-precision') ||
      typeof ref !== 'string' ||
      !ref ||
      rejected.has(ref)
    )
      return false;
    rejected.set(ref, { child, message });
  }
  if (!rejected.size || invalidGeometryBounds(usable)) return false;
  const failed = rejectedEdges(discovered, rejected);
  if (!failed) return false;
  const failures = (diagnostics.dependencyFailures ??= []);
  for (const [ref, { path, kind }] of failed) {
    const { child, message } = rejected.get(ref)!;
    // The caller still owns this group until export completes, including any
    // shared STL buffers. It will release it in the normal finally block.
    root.remove(child);
    if (kind === 'mod') diagnostics.renderableModCount--;
    else diagnostics.renderableStlCount--;
    if (failures.length < 64)
      failures.push({ path, reason: 'capacity-exceeded', message, evidence: ref });
  }
  applyIssues(diagnostics);
  return true;
}

/** Reattach traversal evidence once, after any visible-root or outline reconciliation. */
export function finalizeSplitDiagnostics(
  result: DevGlbSerializationResult,
  plan: DevGeometryCompilePlan,
) {
  const { diagnostics } = result;
  if (plan.issues) appendIssues(diagnostics, plan.issues);
  applyIssues(diagnostics);
  result.status = diagnostics.status;
  if (!result.bytes) return noGeometryFailure(plan.canonicalDevPath, diagnostics);
}

function noGeometryFailure(path: string, diagnostics: DevGlbSerializationDiagnostics) {
  const failure = diagnostics.dependencyFailures?.[0];
  if (failure) return dependencyError(path, failure);
  if (diagnostics.sourceDiagnostics?.length)
    return new InvalidDevGeometryError(
      path,
      'source-fields-invalid',
      JSON.stringify(diagnostics.sourceDiagnostics),
    );
}

function requireModSource(files: Map<string, File>, canonicalDevPath: string, path: string) {
  if (!getFileByPath(files, path))
    throw MissingDevDependencyError.forPath(
      canonicalDevPath,
      path,
      path.toLowerCase().endsWith('.gl') ? 'GL' : 'MOD',
    );
}

/**
 * 把单个 DEV 文件引用的所有 MOD + STL 序列化为一个 GLB 二进制。
 *
 * 流程：
 * 1. discoverGeometriesFromDevPath（parentTransform=IDENTITY）获取 DEV 内部几何
 *    - 返回的 placementTransformMatrix = DEV × PHM（不含 CBM）
 * 2. 对每个 MOD/STL 加载 Group，applyPlacementTransformToSceneUnits 烘焙到顶点
 * 3. 所有 Group 合并到 devGroup
 * 4. GLTFExporter 序列化 devGroup → GLB bytes
 *
 * placement 烘焙策略：
 * - 烘焙到 .glb：Entity.TransformMatrix + mm→m + DEV × PHM × SUBDEVICE
 * - 不烘焙：CBM 累积矩阵（运行时由加载方应用）
 *
 * @param devPath DEV 文件路径（如 "DEV/abc.dev"）
 * @param files GIM 解压后的文件集合
 * @returns 部分来源失败时返回可用几何和诊断，全根失败时抛错。
 */
export async function serializeDevToGlbDetailed(
  devPath: string,
  files: Map<string, File>,
  options: {
    direct?: boolean;
    parseXml?: (text: string, path: string) => XmlModDocument;
    discovery?: import('./modGeometryDiscovery.js').GeometryDiscoveryOptions;
    lod?: import('../../geometry-compiler/xmlModGeometry.js').DeviceLod;
    timings?: Record<string, number>;
    onStage?: import('../../measurement/core.js').StageObserver;
    /** Pre-discovered edges from analyzeDevCompilation. */
    canonicalDevPath?: string;
    discovered?: DiscoveredGeometries;
    /** Compile one assembly-subtree part; exact occurrence reference paths. */
    partition?: {
      referencePaths: readonly string[];
      allowSmallFallback?: boolean;
      rootSlice?: { index: number; total: number };
    };
  } = {},
): Promise<DevGlbSerializationResult> {
  // A missing root cannot produce a valid empty cache entry.
  const normalizedDevPath = devPath.replace(/\\/g, '/');
  const canonicalDevPath =
    options.canonicalDevPath ?? getFileEntryResolver(files)(normalizedDevPath) ?? normalizedDevPath;
  if (!getFileByPath(files, canonicalDevPath)) {
    throw MissingDevDependencyError.forPath(canonicalDevPath, canonicalDevPath, 'DEV');
  }

  // 1. 发现 DEV 内部所有 MOD/STL 几何（parentTransform = IDENTITY，不含 CBM）
  const analyzed =
    options.discovered ??
    (await discoverGeometriesFromDevPath(canonicalDevPath, files, IDENTITY_MATRIX.slice(), {
      ...options.discovery,
      strictDependencies: true,
    }));
  const discovered = selectEdges(analyzed, options.partition?.referencePaths);
  const diagnostics = initialDiagnostics(discovered);

  if (discovered.mods.length === 0 && discovered.stls.length === 0) {
    diagnostics.reason = discovered.reason ?? 'dev-no-solidmodel';
    const failure = noGeometryFailure(canonicalDevPath, diagnostics);
    if (failure) throw failure;
    return { status: diagnostics.status, bytes: null, diagnostics };
  }
  let sawEmptyDeviceXml = false;

  // 2. 加载所有 MOD + STL，烘焙 placement 到顶点，合并到 devGroup
  const { loadXmlModFromFiles, applyPlacementTransformToSceneUnits } =
    await import('../../geometry-compiler/xmlModLoader.js');
  const { parseStlBinary } = await import('../../geometry-compiler/stlLoader.js');
  const { applyPhmColorOverride } = await import('../../geometry-compiler/xmlModGeometry.js');

  const devGroup = new THREE.Group();
  devGroup.name = `glb-dev:${canonicalDevPath}`;
  devGroup.userData.devPath = canonicalDevPath;
  const ownedSourceGroups = new Set<THREE.Group>();
  const stlSources = new Map<string, THREE.Group>();
  const stlCounts = new Map<string, number>();
  for (const edge of discovered.stls)
    stlCounts.set(edge.stlPath, (stlCounts.get(edge.stlPath) ?? 0) + 1);
  const disposedStlGeometries = new Set<THREE.BufferGeometry>();
  const disposedStlMaterials = new Set<THREE.Material>();

  let modLoaded = 0;
  let stlLoaded = 0;
  const readXmlDiagnostics = (group: THREE.Group): XmlModGeometryDiagnostics | undefined => {
    const value: unknown = group.userData[XML_MOD_GEOMETRY_DIAGNOSTICS_KEY];
    if (!value || typeof value !== 'object') return undefined;
    return value as XmlModGeometryDiagnostics;
  };
  const addUnsupportedCounts = (counts: Record<string, number>): void => {
    for (const [type, count] of Object.entries(counts)) {
      diagnostics.unsupportedPrimitiveTypeCounts[type] =
        (diagnostics.unsupportedPrimitiveTypeCounts[type] ?? 0) + count;
    }
  };
  const disposeStlGroup = (group: THREE.Group): void => {
    group.traverse((object) => {
      const mesh = object as THREE.Mesh;
      if (mesh.geometry && !disposedStlGeometries.has(mesh.geometry)) {
        disposedStlGeometries.add(mesh.geometry);
        mesh.geometry.dispose();
      }
      const materials = Array.isArray(mesh.material)
        ? mesh.material
        : mesh.material
          ? [mesh.material]
          : [];
      for (const material of materials)
        if (!disposedStlMaterials.has(material)) {
          disposedStlMaterials.add(material);
          material.dispose();
        }
    });
  };
  const disposeSourceGroup = (group: THREE.Group): void => {
    ownedSourceGroups.delete(group);
    group.removeFromParent();
    // XML MOD/GL groups use the process-wide primitive/material caches. Only
    // their merged geometry and instance-owned materials may be released.
    if (readXmlDiagnostics(group)) disposeXmlModGroup(group);
    else disposeStlGroup(group);
  };

  async function loadModGeometry() {
    let smallFallback: { geo: (typeof discovered.mods)[number]; extent: number } | undefined;
    // 加载 MOD
    for (const geo of discovered.mods) {
      try {
        requireModSource(files, canonicalDevPath, geo.modPath);
        const group = await loadXmlModFromFiles(
          geo.modPath,
          files,
          geo.phmColor,
          geo.phmColorMaxA,
          {
            strict: true,
            standardPaint: geo.standardPaint,
            parseXml: options.parseXml,
            lod: options.lod,
            timings: options.timings,
            onStage: options.onStage,
            outline: {
              placementMatrix: geo.placementTransformMatrix,
              deferSmallPartFallback: true,
              rootSlice: options.partition?.rootSlice,
            },
          },
        );
        if (!group) continue;
        ownedSourceGroups.add(group);
        const xmlDiagnostics = readXmlDiagnostics(group);
        if (xmlDiagnostics) {
          appendSourceDiagnostics(diagnostics, xmlDiagnostics.sourceDiagnostics);
          if (xmlDiagnostics.previewShapes?.length)
            diagnostics.previewShapes = [
              ...new Set([...(diagnostics.previewShapes ?? []), ...xmlDiagnostics.previewShapes]),
            ].sort();
          if (xmlDiagnostics.status === 'empty' && !xmlDiagnostics.omittedSmallParts)
            sawEmptyDeviceXml = true;
          addUnsupportedCounts(xmlDiagnostics.unsupportedPrimitiveTypeCounts);
          diagnostics.failedVisibleRootCount =
            (diagnostics.failedVisibleRootCount ?? 0) +
            (xmlDiagnostics.failedVisibleRoots?.length ?? 0);
          diagnostics.failedVisibleRoots ??= [];
          for (const failure of xmlDiagnostics.failedVisibleRoots ?? [])
            if (diagnostics.failedVisibleRoots.length < 64)
              diagnostics.failedVisibleRoots.push({ modPath: geo.modPath, ...failure });
          diagnostics.representationPolicy = xmlDiagnostics.representationPolicy;
          diagnostics.approximatedBooleans ??= { Union: 0, Difference: 0, Intersection: 0 };
          for (const op of ['Union', 'Difference', 'Intersection'] as const)
            diagnostics.approximatedBooleans[op] += xmlDiagnostics.approximatedBooleans?.[op] ?? 0;
          diagnostics.omittedSmallParts =
            (diagnostics.omittedSmallParts ?? 0) + (xmlDiagnostics.omittedSmallParts ?? 0);
          const extent = xmlDiagnostics.omittedMaxExtentMm ?? 0;
          if (
            xmlDiagnostics.omittedSmallParts &&
            (!smallFallback ||
              extent > smallFallback.extent ||
              (extent === smallFallback.extent &&
                edgeReference(geo) < edgeReference(smallFallback.geo)))
          )
            smallFallback = { geo, extent };
          diagnostics.omittedMaxExtentMm = Math.max(diagnostics.omittedMaxExtentMm ?? 0, extent);
          diagnostics.simplifiedBooleans =
            (diagnostics.simplifiedBooleans ?? 0) + (xmlDiagnostics.simplifiedBooleans ?? 0);
        }
        // EMPTY_DEVICE_XML and MODs whose parsed entities have no supported
        // renderable primitive are deterministic empty geometry. Do not add an
        // empty Group to the exported scene: an otherwise-empty DEV must become
        // the explicit `empty` manifest state, while mixed DEV content keeps its
        // real meshes only.
        if (!hasRenderableGeometry(group)) {
          if (
            !xmlDiagnostics ||
            (xmlDiagnostics.status === 'empty' && !xmlDiagnostics.omittedSmallParts)
          )
            diagnostics.emptySourceCount++;
          if (xmlDiagnostics && xmlDiagnostics.status !== 'empty')
            diagnostics.unsupportedSourceCount++;
          disposeSourceGroup(group);
          continue;
        }
        // 烘焙 DEV × PHM placement 到顶点（含 mm→m）
        applyPlacementTransformToSceneUnits(group, geo.placementTransformMatrix);
        group.userData.devPath = geo.devPath;
        group.userData.assemblyPath = geo.assemblyPath;
        group.userData.referencePath = geo.referencePath;
        devGroup.add(group);
        modLoaded++;
        diagnostics.renderableModCount++;
        if (xmlDiagnostics?.status === 'partial') diagnostics.partialSourceCount++;
      } catch (err) {
        recordDependencyFailure(diagnostics, geo.modPath, err);
      }
    }

    return smallFallback;
  }

  async function loadStlGeometry(): Promise<void> {
    // 加载 STL
    for (const geo of discovered.stls) {
      try {
        const file = getFileByPath(files, geo.stlPath);
        if (!file) throw MissingDevDependencyError.forPath(canonicalDevPath, geo.stlPath, 'STL');
        const shared = (stlCounts.get(geo.stlPath) ?? 0) > 1;
        let source = stlSources.get(geo.stlPath);
        if (!source) {
          source = parseStlBinary(await file.arrayBuffer(), geo.stlPath) ?? undefined;
          if (source && shared) {
            stlSources.set(geo.stlPath, source);
            ownedSourceGroups.add(source);
          }
        }
        // The source ID owns one vertex/normal buffer. Occurrence nodes keep
        // their full affine matrix and color; no triangles or occurrences go
        // missing merely to fit one DEV into its unchanged byte ceiling.
        const group = shared ? source?.clone(true) : source;
        if (!group) throw new Error(`STL 解析失败: ${geo.stlPath}`);
        ownedSourceGroups.add(group);
        if (!hasRenderableGeometry(group)) {
          diagnostics.emptySourceCount++;
          disposeSourceGroup(group);
          continue;
        }
        applyPhmColorOverride(group, geo.phmColor, geo.phmColorMaxA, geo.standardPaint);
        if (shared) {
          const placement = new THREE.Matrix4().fromArray(geo.placementTransformMatrix);
          if (placement.determinant() === 0) {
            // Singular matrices cannot transform a normal back to local space.
            // Keep the established baked representation for that occurrence.
            group.traverse((node) => {
              const mesh = node as THREE.Mesh;
              if (mesh.geometry) mesh.geometry = mesh.geometry.clone();
            });
            applyPlacementTransformToSceneUnits(group, geo.placementTransformMatrix);
          } else {
            group.matrixAutoUpdate = false;
            group.matrix.copy(placement);
            group.matrix.elements[12] *= 0.001;
            group.matrix.elements[13] *= 0.001;
            group.matrix.elements[14] *= 0.001;
          }
        } else applyPlacementTransformToSceneUnits(group, geo.placementTransformMatrix);
        group.userData.devPath = geo.devPath;
        group.userData.assemblyPath = geo.assemblyPath;
        group.userData.referencePath = geo.referencePath;
        devGroup.add(group);
        stlLoaded++;
        diagnostics.renderableStlCount++;
      } catch (err) {
        recordDependencyFailure(diagnostics, geo.stlPath, err);
      }
    }
  }

  try {
    const smallFallback = await loadModGeometry();
    await loadStlGeometry();

    // All-small geometry is not a source-empty DEV. Retry only the largest
    // omitted source, keeping one real silhouette instead of hiding the device.
    if (
      devGroup.children.length === 0 &&
      smallFallback &&
      (!options.partition || options.partition.allowSmallFallback)
    ) {
      const geo = smallFallback.geo;
      const group = await loadXmlModFromFiles(geo.modPath, files, geo.phmColor, geo.phmColorMaxA, {
        strict: true,
        standardPaint: geo.standardPaint,
        parseXml: options.parseXml,
        lod: options.lod,
        outline: { placementMatrix: geo.placementTransformMatrix },
      });
      if (group) ownedSourceGroups.add(group);
      if (group && hasRenderableGeometry(group)) {
        applyPlacementTransformToSceneUnits(group, geo.placementTransformMatrix);
        group.userData.devPath = geo.devPath;
        group.userData.assemblyPath = geo.assemblyPath;
        group.userData.referencePath = geo.referencePath;
        devGroup.add(group);
        modLoaded++;
        diagnostics.renderableModCount++;
        if (readXmlDiagnostics(group)?.status === 'partial') diagnostics.partialSourceCount++;
      } else if (group) disposeSourceGroup(group);
    }
    if (devGroup.children.length === 0) {
      // A failed partition can still have healthy siblings. Only the root
      // decides whether there is a usable representation.
      const failure = noGeometryFailure(canonicalDevPath, diagnostics);
      if (failure && !options.partition) throw failure;
      diagnostics.status = diagnostics.unsupportedSourceCount > 0 ? 'unsupported' : 'empty';
      diagnostics.reason =
        diagnostics.unsupportedSourceCount > 0
          ? 'parser-unsupported'
          : sawEmptyDeviceXml
            ? 'empty-device-xml'
            : (discovered.reason ?? 'assembly-node-without-own-geometry');
      if (failure) applyIssues(diagnostics);
      return {
        status: diagnostics.status,
        bytes: null,
        diagnostics,
        ...(smallFallback
          ? {
              smallFallback: {
                referencePath: edgeReference(smallFallback.geo),
                extent: smallFallback.extent,
              },
            }
          : {}),
      };
    }

    diagnostics.status =
      diagnostics.unsupportedSourceCount > 0 ||
      diagnostics.partialSourceCount > 0 ||
      diagnostics.emptySourceCount > 0
        ? 'partial'
        : 'complete';

    applyIssues(diagnostics);
    debugLog(
      DEBUG_GIM_CACHE,
      `[glbCache] DEV ${canonicalDevPath}: ${modLoaded} MOD + ${stlLoaded} STL 合并完成`,
    );

    // Finite source coordinates can still be corrupt. Reject before exporting
    // and publishing a normal GLB, using the existing scene extent budget.
    // Do not clamp source values or remove entities and label the DEV complete.
    const invalidExtent = invalidGeometryExtent(devGroup);
    if (invalidExtent && !isolatePrecisionFailures(devGroup, discovered, diagnostics)) {
      for (const group of ownedSourceGroups) disposeSourceGroup(group);
      // Verify source placements independently of primitive mesh construction.
      // An arbitrary renderer/serializer failure is never a source tombstone.
      const { parseXmlMod } = await import('../../gim/geometry/xmlModParser.js');
      const origins = new THREE.Box3();
      const sources: string[] = [];
      for (const edge of discovered.mods) {
        const file = getFileByPath(files, edge.modPath);
        if (!file) throw new Error(`Source evidence missing: ${edge.modPath}`);
        const doc = (options.parseXml ?? parseXmlMod)(await file.text(), edge.modPath);
        for (const entity of doc.entities) {
          if (!entity.visible) continue;
          const point = new THREE.Vector3()
            .applyMatrix4(new THREE.Matrix4().fromArray(entity.transformMatrix))
            .applyMatrix4(new THREE.Matrix4().fromArray(edge.placementTransformMatrix))
            .multiplyScalar(0.001);
          origins.expandByPoint(point);
          if (sources.length < 8 && point.length() > GEOMETRY_MAX_EXTENT_M)
            sources.push(
              `${edge.modPath} Entity ${entity.id}: ${entity.transformMatrix.join(',')}`,
            );
        }
      }
      const span = origins.getSize(new THREE.Vector3());
      const sourceEvidence =
        Number.isFinite(span.length()) && Math.max(span.x, span.y, span.z) > GEOMETRY_MAX_EXTENT_M
          ? `source-origin-span-v1: ${span.toArray().join(',')}; ${sources.join('; ')}`
          : undefined;
      throw new InvalidDevGeometryError(
        canonicalDevPath,
        `${invalidExtent}; sources: ${[...discovered.mods.map((r) => r.modPath), ...discovered.stls.map((r) => r.stlPath)].join(', ')}`,
        sourceEvidence,
      );
    }

    return await outputTemplate(devGroup, canonicalDevPath, diagnostics, options);
  } finally {
    // Includes dependency/placement failures before export and groups not yet
    // attached to devGroup. Cache-owned MOD resources keep their own lifetime.
    for (const group of ownedSourceGroups) disposeSourceGroup(group);
  }
}

function exportGroupToGlb(group: THREE.Group, devPath: string): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    new GLTFExporter().parse(
      group,
      (gltf) => {
        if (gltf instanceof ArrayBuffer) resolve(new Uint8Array(gltf));
        else reject(new Error(`GLTFExporter 输出类型无效: ${devPath}`));
      },
      (error: unknown) => {
        const detail = error instanceof Error ? error.message : String(error);
        reject(new Error(`DEV 序列化失败: ${devPath}: ${detail}`));
      },
      { binary: true },
    );
  });
}

/** Sum the diagnostics of assembly-subtree parts without pretending each part
 * was a complete DEV. */
export function aggregateDevGlbDiagnostics(
  results: readonly DevGlbSerializationResult[],
): DevGlbSerializationDiagnostics {
  const aggregate: DevGlbSerializationDiagnostics = {
    status: 'empty',
    discoveredModCount: 0,
    discoveredStlCount: 0,
    renderableModCount: 0,
    renderableStlCount: 0,
    emptySourceCount: 0,
    unsupportedSourceCount: 0,
    partialSourceCount: 0,
    unsupportedPrimitiveTypeCounts: {},
    failedVisibleRootCount: 0,
    failedVisibleRoots: [],
    approximatedBooleans: { Union: 0, Difference: 0, Intersection: 0 },
    omittedSmallParts: 0,
    omittedMaxExtentMm: 0,
    simplifiedBooleans: 0,
  };
  const hasBytes = results.some((result) => !!result.bytes?.byteLength);
  for (const result of results) {
    const d = result.diagnostics;
    appendIssues(aggregate, d);
    aggregate.discoveredModCount += d.discoveredModCount;
    aggregate.discoveredStlCount += d.discoveredStlCount;
    aggregate.renderableModCount += d.renderableModCount;
    aggregate.renderableStlCount += d.renderableStlCount;
    aggregate.emptySourceCount += d.emptySourceCount;
    aggregate.unsupportedSourceCount += d.unsupportedSourceCount;
    aggregate.partialSourceCount += d.partialSourceCount;
    aggregate.omittedSmallParts = (aggregate.omittedSmallParts ?? 0) + (d.omittedSmallParts ?? 0);
    aggregate.omittedMaxExtentMm = Math.max(
      aggregate.omittedMaxExtentMm ?? 0,
      d.omittedMaxExtentMm ?? 0,
    );
    aggregate.simplifiedBooleans =
      (aggregate.simplifiedBooleans ?? 0) + (d.simplifiedBooleans ?? 0);
    aggregate.failedVisibleRootCount =
      (aggregate.failedVisibleRootCount ?? 0) + (d.failedVisibleRootCount ?? 0);
    if (!aggregate.representationPolicy || d.representationPolicy === 'detailed')
      aggregate.representationPolicy = d.representationPolicy;
    if (d.previewShapes?.length)
      aggregate.previewShapes = [
        ...new Set([...(aggregate.previewShapes ?? []), ...d.previewShapes]),
      ].sort();
    for (const [type, count] of Object.entries(d.unsupportedPrimitiveTypeCounts)) {
      aggregate.unsupportedPrimitiveTypeCounts[type] =
        (aggregate.unsupportedPrimitiveTypeCounts[type] ?? 0) + count;
    }
    for (const op of ['Union', 'Difference', 'Intersection'] as const) {
      aggregate.approximatedBooleans![op] += d.approximatedBooleans?.[op] ?? 0;
    }
    for (const failure of d.failedVisibleRoots ?? []) {
      if ((aggregate.failedVisibleRoots?.length ?? 0) < 64)
        aggregate.failedVisibleRoots!.push(failure);
    }
    if (!aggregate.reason && d.reason) aggregate.reason = d.reason;
  }
  if (!aggregate.failedVisibleRoots?.length) delete aggregate.failedVisibleRoots;
  if (!aggregate.failedVisibleRootCount) delete aggregate.failedVisibleRootCount;
  if (
    !aggregate.approximatedBooleans ||
    !Object.values(aggregate.approximatedBooleans).some(Boolean)
  )
    delete aggregate.approximatedBooleans;
  if (!aggregate.omittedSmallParts) delete aggregate.omittedSmallParts;
  if (!aggregate.omittedMaxExtentMm) delete aggregate.omittedMaxExtentMm;
  if (!aggregate.simplifiedBooleans) delete aggregate.simplifiedBooleans;
  aggregate.status = hasBytes
    ? results.some((result) => result.status !== 'complete')
      ? 'partial'
      : 'complete'
    : results.some((result) => result.status === 'unsupported')
      ? 'unsupported'
      : 'empty';
  return aggregate;
}

function disposeLoadedScene(scene: THREE.Object3D): void {
  scene.traverse((object) => {
    const mesh = object as THREE.Mesh;
    mesh.geometry?.dispose?.();
    const materials = Array.isArray(mesh.material)
      ? mesh.material
      : mesh.material
        ? [mesh.material]
        : [];
    for (const material of materials) material?.dispose?.();
  });
}

/**
 * Merge independently compiled assembly-subtree GLBs into one DEV template.
 * Each part already has its DEV × PHM placement baked, so adding the parsed
 * scenes under one root preserves the exact world geometry. The result keeps
 * the single-template cache contract; parts never become second identities.
 */
export async function mergeDevGlbParts(
  devPath: string,
  parts: readonly Uint8Array[],
): Promise<Uint8Array> {
  if (!parts.length) throw new Error(`DEV GLB split has no parts: ${devPath}`);
  const merged = new THREE.Group();
  merged.name = `glb-dev:${devPath}`;
  const scenes: THREE.Object3D[] = [];
  try {
    for (const bytes of parts) {
      const asset = await parseDevGlbAsset(devPath, bytes);
      if (!asset) throw new Error(`DEV GLB part parse failed: ${devPath}`);
      scenes.push(asset.scene);
      merged.add(asset.scene);
    }
    const invalidExtent = invalidGeometryExtent(merged);
    if (invalidExtent)
      throw new Error(`DEV merged geometry rejected: ${devPath}: ${invalidExtent}`);
    return await exportGroupToGlb(merged, devPath);
  } finally {
    for (const scene of scenes) {
      merged.remove(scene);
      disposeLoadedScene(scene);
    }
  }
}

// ===== GLB 加载（方案 C v2：DEV 粒度缓存命中路径） =====

/**
 * 从 GLB 二进制加载 DEV Group。
 *
 * 加载后的 Group 包含 DEV 内部所有 MOD + STL（placement 已烘焙）。
 * 调用方需额外应用 CBM 累积矩阵（applyPlacementTransformToSceneUnits）。
 *
 * @param devPath DEV 文件路径（用于日志）
 * @param glbBytes GLB 二进制字节
 * @returns THREE.Group；加载失败返回 null
 */
export function loadDevGlb(devPath: string, glbBytes: Uint8Array): Promise<THREE.Group | null> {
  return parseDevGlbAsset(devPath, glbBytes).then((asset) => asset?.scene ?? null);
}

/**
 * Parse a DEV GLB and retain the small amount of GLTF metadata needed by the
 * session-local template validator. `loadDevGlb` serves callers that need
 * only the scene.
 */
export function parseDevGlbAsset(
  devPath: string,
  glbBytes: Uint8Array,
): Promise<{ scene: THREE.Group; animations: THREE.AnimationClip[] } | null> {
  const loader = getGltfLoader();
  // GLTFLoader reads the binary input without transferring or modifying it.
  const ab =
    glbBytes.buffer instanceof ArrayBuffer &&
    glbBytes.byteOffset === 0 &&
    glbBytes.byteLength === glbBytes.buffer.byteLength
      ? glbBytes.buffer
      : glbBytes.slice().buffer;

  return new Promise((resolve) => {
    loader.parse(
      ab,
      '',
      (gltf) => {
        const group = gltf.scene;
        const { nodes } = gltf.parser.json as { nodes?: { matrix?: number[] }[] };
        // GLTFLoader decomposes matrix nodes into TRS. Restore the source
        // matrix before any world update so shear/reflection is never lost.
        group.traverse((object) => {
          const index = gltf.parser.associations.get(object)?.nodes;
          const matrix = index === undefined ? undefined : nodes?.[index]?.matrix;
          if (matrix) {
            object.matrix.fromArray(matrix);
            object.matrixAutoUpdate = false;
          }
        });
        group.name = `glb-dev:${devPath}`;
        group.userData.devPath = devPath;
        resolve({ scene: group, animations: gltf.animations ?? [] });
      },
      (error) => {
        logger.error(`[glbCache] DEV GLB 加载失败: ${devPath}`, error);
        resolve(null);
      },
    );
  });
}

async function outputTemplate(
  devGroup: THREE.Group,
  canonicalDevPath: string,
  diagnostics: DevGlbSerializationDiagnostics,
  options: NonNullable<Parameters<typeof serializeDevToGlbDetailed>[2]>,
): Promise<DevGlbSerializationResult> {
  const { timings } = options;
  if (options.direct && !options.partition) {
    const { ownedDeviceBatch } = await import('../../geometry-compiler/station/deviceBatch.js');
    const { bytes, parts } = ownedDeviceBatch(devGroup, canonicalDevPath, DEV_GLB_MAX_BYTES);
    return { status: diagnostics.status, bytes, diagnostics, directParts: parts };
  }
  // 3. 序列化 devGroup → GLB
  const exportStarted = performance.now();
  const bytes = await exportGroupToGlb(devGroup, canonicalDevPath);
  if (timings)
    timings.exportWallMs = (timings.exportWallMs ?? 0) + performance.now() - exportStarted;
  return { status: diagnostics.status, bytes, diagnostics };
}

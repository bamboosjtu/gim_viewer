import { SourceMatrixDecoder, type SourceMatrixPolicy } from '@gim/gim-sdk/parser';
import { logger } from '../../utils/logger.js';
/**
 * 变电工程几何发现服务。
 *
 * 走 CBM 节点 → DEV → PHM → MOD/STL 引用链，发现需要加载的几何来源。
 *
 * 引用链（详见 docs/schema/geometry-model.md §引用关系）：
 * - CBM.OBJECTMODELPOINTER → DEV 文件名（裸名，如 "abc.dev"）
 * - DEV.SOLIDMODELn → PHM 或子 DEV
 * - PHM.SOLIDMODELn → MOD / GL / STL 文件名
 *
 * 引用使用共享条目索引，解析相对路径并保留实际归档键。
 *
 * 当前范围：
 * - SOLIDMODELS 路径（CBM → DEV → PHM → MOD/STL）
 * - SUBDEVICES 递归路径（DEV → SUBDEVICE → child DEV）
 * - **PHM 嵌套递归**（BIMBase 实测最深 4 层；docs/schema/geometry-model.md）：
 *   PHM.SOLIDMODELn 可指向 .phm，逐边乘 TRANSFORMMATRIXn 向下累积，visited 防环
 * - 返回实例级放置矩阵；同一个 MOD/STL 文件可被多次实例化
 */

import type { CbmNode } from '../../gim/types.js';
import type { GeometryDiagnosticReason } from '../../gim/geometry/geometryDiagnostics.js';
import type { XmlModColor } from '../../gim/geometry/ir.js';
import * as THREE from 'three';
import { parseDev } from '../../gim/geometry/devParser.js';
import {
  stationPaint,
  stationColorMode,
  type StationPaint,
} from '@gim/gim-primitives/geometry/stationPalette.js';
import { parsePhm } from '../../gim/geometry/phmParser.js';
import { PARSER_LIMITS } from '@gim/gim-primitives/parserLimits.js';
import { getFileByPath } from '../../gim/fileLookup.js';
import { getFileEntryResolver } from '../../gim/entryResolver.js';
import {
  MissingDevDependencyError,
  dependencyError,
  recordDependencyFailure,
  type DevDependencyFailure,
} from '../../gim/geometry/sourceGeometryError.js';

function sourcePath(files: Map<string, File>, reference: string, owner = ''): string {
  return getFileEntryResolver(files)(reference, owner) ?? reference.replace(/\\/g, '/');
}

const IDENTITY_MATRIX = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

/** 发现的 MOD 几何来源 */
export interface DiscoveredModGeometry {
  standardPaint?: StationPaint;
  rootOccurrence?: string;
  assemblyPath?: string;
  referencePath?: string;
  /** XML 几何文件完整路径（如 "MOD/abc.mod" 或 "MOD/abc.gl"） */
  modPath: string;
  /** 实例唯一键：同一个 MOD 文件可被不同矩阵多次实例化 */
  instanceKey: string;
  /** CBM/DEV/SUBDEVICE/PHM 累积放置矩阵（GIM 原始单位，列主序） */
  placementTransformMatrix: number[];
  /** DEV SOLIDMODELS 块的 TRANSFORMMATRIX（列主序 / Three.js Matrix4.elements，长度 16） */
  devTransformMatrix: number[];
  /** PHM SOLIDMODELn 的 TRANSFORMMATRIX（列主序 / Three.js Matrix4.elements，长度 16） */
  phmTransformMatrix: number[];
  /** PHM COLORn（MOD 引用为 undefined，STL 引用必非空） */
  phmColor?: XmlModColor;
  /** PHM 文件内 COLORn.A 最大值，用于判定透明度刻度 */
  phmColorMaxA?: number;
  /** DEV 文件路径（用于诊断） */
  devPath: string;
  /** PHM 文件路径（用于诊断） */
  phmPath: string;
}

/** 发现的 STL 几何来源 */
export interface DiscoveredStlGeometry {
  standardPaint?: StationPaint;
  rootOccurrence?: string;
  assemblyPath?: string;
  referencePath?: string;
  /** STL 文件完整路径（如 "MOD/abc.stl"） */
  stlPath: string;
  /** 实例唯一键：同一个 STL 文件可被不同矩阵多次实例化 */
  instanceKey: string;
  /** CBM/DEV/SUBDEVICE/PHM 累积放置矩阵（GIM 原始单位，列主序） */
  placementTransformMatrix: number[];
  /** DEV SOLIDMODELS 块的 TRANSFORMMATRIX（列主序 / Three.js Matrix4.elements，长度 16） */
  devTransformMatrix: number[];
  /** PHM SOLIDMODELn 的 TRANSFORMMATRIX（列主序 / Three.js Matrix4.elements，长度 16） */
  phmTransformMatrix: number[];
  /** PHM COLORn（STL 引用必非空） */
  phmColor?: XmlModColor;
  /** PHM 文件内 COLORn.A 最大值，用于判定透明度刻度 */
  phmColorMaxA?: number;
  /** DEV 文件路径（用于诊断） */
  devPath: string;
  /** PHM 文件路径（用于诊断） */
  phmPath: string;
}

/** 几何发现结果 */
export interface DiscoveredGeometries {
  dependencyFailures?: DevDependencyFailure[];
  sourceDiagnostics?: import('../../gim/sourceDocument.js').SourceDiagnostic[];
  mods: DiscoveredModGeometry[];
  stls: DiscoveredStlGeometry[];
  /** 无任何可渲染几何时的来源原因（用于 DEV 诊断）。 */
  reason?: GeometryDiagnosticReason;
}

/** Raw browsing may hydrate leaves later. Template discovery requires actual leaf entries. */
export interface GeometryDiscoveryOptions {
  parseDev?: typeof parseDev;
  parsePhm?: typeof parsePhm;
  strictDependencies?: boolean;
  rootOccurrence?: string;
}

/**
 * 从 CBM 节点出发，发现所有需要加载的 MOD/STL 几何来源。
 *
 * 对真实 CBM 设备节点，rootTransform 取 node.transformMatrix（已含父链累积）。
 * 对 DEV_SUBDEVICE 虚拟节点，node.transformMatrix 仅含 SUBDEVICE 局部变换，
 * 调用方需传入 parentCbmTransform（父 CBM 链的累积矩阵），两者相乘得到完整 root。
 *
 * @param node CBM 节点（必须带 devPath）
 * @param files GIM 解压后的文件集合；为 null 时（缓存命中）返回空
 * @param parentCbmTransform 父 CBM 链累积矩阵（用于 DEV_SUBDEVICE 虚拟节点）
 * @returns 发现的 MOD + STL 几何来源列表；找不到 DEV/PHM 时返回空
 */
export async function discoverGeometriesFromNode(
  node: CbmNode,
  files: Map<string, File> | null,
  parentCbmTransform?: number[],
  policy?: SourceMatrixPolicy,
): Promise<DiscoveredGeometries> {
  const empty: DiscoveredGeometries = { mods: [], stls: [] };
  if (!node.devPath || !files) return empty;

  const localTransform = nodeMatrix(node, policy);
  const rootTransform =
    parentCbmTransform && parentCbmTransform.length === 16
      ? multiplyMatrices(parentCbmTransform, localTransform)
      : localTransform;
  return discoverGeometriesFromDevPath(
    sourcePath(files, node.devPath, node.path),
    files,
    rootTransform,
    {
      rootOccurrence: node.path,
      parseDev: (text, path) => parseDev(text, path, policy),
      parsePhm: (text, path) => parsePhm(text, path, policy),
    },
  );
}

interface Branch {
  path: string;
  transform: number[];
  visited: Set<string>;
  depth: number;
  assembly: string;
  reference: string;
}
interface PhmBranch extends Branch {
  devPath: string;
  devEntryMatrix: number[];
  standardPaint?: StationPaint;
}

/** One result per root. Child DEV and PHM visits contribute to the same evidence. */
class AssemblyDiscovery {
  readonly result: DiscoveredGeometries = { mods: [], stls: [] };
  private emptyReason?: GeometryDiagnosticReason;
  private instances = 0;

  constructor(
    private readonly files: Map<string, File>,
    private readonly options: GeometryDiscoveryOptions,
  ) {}

  private failure(path: string, error: unknown) {
    recordDependencyFailure(this.result, path, error);
    if (!this.options.strictDependencies) logger.warn(`[modDiscovery] ${String(error)}`);
  }

  private async read<T extends Pick<DiscoveredGeometries, 'sourceDiagnostics'>>(
    branch: Branch,
    kind: 'DEV' | 'PHM',
    parse: (text: string, path: string) => T,
  ) {
    const { path, depth, visited } = branch;
    if (depth > PARSER_LIMITS.maxRecursionDepth)
      throw Error(`几何 ${kind} 递归深度超过 ${PARSER_LIMITS.maxRecursionDepth}`);
    const key = path.toLowerCase();
    if (visited.has(key)) return;
    visited.add(key);
    try {
      const file = getFileByPath(this.files, path);
      if (!file) throw MissingDevDependencyError.forPath(path, path, kind);
      const doc = parse(await file.text(), path);
      if (doc.sourceDiagnostics?.length) {
        const rows = (this.result.sourceDiagnostics ??= []);
        rows.push(...doc.sourceDiagnostics.slice(0, 64 - rows.length));
      }
      return doc;
    } catch (error) {
      this.failure(path, error);
    }
  }

  async device(branch: Branch): Promise<void> {
    const doc = await this.read(branch, 'DEV', this.options.parseDev ?? parseDev);
    if (!doc) return;
    if (doc.isEmpty) {
      this.emptyReason ??= 'dev-no-solidmodel';
      return;
    }
    const standardPaint =
      stationColorMode() === 'standard' ? stationPaint([doc.symbolName, doc.type]) : undefined;
    for (const [ordinal, edge] of doc.solidModels.entries()) {
      const child = this.child(
        branch,
        edge.solidModelPath,
        edge.transformMatrix,
        'solid:' + ordinal,
      );
      if (/\.dev$/i.test(child.path)) await this.device(child);
      else if (/\.phm$/i.test(child.path))
        await this.phm({
          ...child,
          assembly: branch.assembly,
          devPath: branch.path,
          devEntryMatrix: edge.transformMatrix,
          standardPaint,
        });
      else this.failure(child.path, Error('DEV 引用了不支持的几何文件: ' + child.path));
    }
    for (const sub of doc.subDevices)
      await this.device(
        this.child(branch, sub.devPath, sub.transformMatrix, 'sub:' + sub.sourceIndex),
      );
  }

  private child(branch: Branch, reference: string, matrix: number[], slot: string): Branch {
    return {
      path: sourcePath(this.files, reference, branch.path),
      transform: multiplyMatrices(branch.transform, matrix),
      visited: new Set(branch.visited),
      depth: branch.depth + 1,
      reference: branch.reference + '/' + slot,
      assembly: branch.assembly ? branch.assembly + '/' + slot : slot,
    };
  }

  private async phm(branch: PhmBranch): Promise<void> {
    const doc = await this.read(branch, 'PHM', this.options.parsePhm ?? parsePhm);
    if (!doc) return;
    if (doc.isEmpty) this.emptyReason ??= 'phm-no-solidmodel';
    for (const [ordinal, edge] of doc.solidModels.entries()) {
      const slot = 'phm:' + ordinal;
      if (/\.phm$/i.test(edge.solidModelPath)) {
        const child = this.child(branch, edge.solidModelPath, edge.transformMatrix, slot);
        await this.phm({ ...branch, ...child, assembly: branch.assembly });
      } else this.leaf(branch, edge, doc.colorMaxA, branch.reference + '/' + slot);
    }
  }

  private leaf(
    branch: PhmBranch,
    edge: ReturnType<typeof parsePhm>['solidModels'][number],
    phmColorMaxA: number | undefined,
    referencePath: string,
  ) {
    const path = sourcePath(this.files, edge.solidModelPath, branch.path);
    const kind = /\.stl$/i.test(path)
      ? 'STL'
      : /\.gl$/i.test(path)
        ? 'GL'
        : /\.mod$/i.test(path)
          ? 'MOD'
          : undefined;
    if (!kind) return this.failure(path, Error('PHM 引用了不支持的几何文件: ' + path));
    if (++this.instances > PARSER_LIMITS.maxGeometryInstances)
      throw Error(`几何实例数超过安全上限 ${PARSER_LIMITS.maxGeometryInstances}`);
    if (this.options.strictDependencies && !getFileByPath(this.files, path))
      return this.failure(path, MissingDevDependencyError.forPath(branch.devPath, path, kind));
    const occurrence = {
      standardPaint: branch.standardPaint,
      instanceKey: occurrenceGeometryKey(this.options.rootOccurrence ?? '', referencePath),
      rootOccurrence: this.options.rootOccurrence,
      assemblyPath: branch.assembly,
      referencePath,
      placementTransformMatrix: multiplyMatrices(branch.transform, edge.transformMatrix),
      devTransformMatrix: branch.devEntryMatrix,
      phmTransformMatrix: edge.transformMatrix,
      phmColor: edge.color,
      phmColorMaxA,
      devPath: branch.devPath,
      phmPath: branch.path,
    };
    if (kind === 'STL') this.result.stls.push({ ...occurrence, stlPath: path });
    else this.result.mods.push({ ...occurrence, modPath: path });
  }

  finish(dev: string) {
    const result = this.result;
    if (!result.mods.length && !result.stls.length) {
      const failure = result.dependencyFailures?.[0];
      if (failure && this.options.strictDependencies) throw dependencyError(dev, failure);
      result.reason =
        failure?.reason ??
        (result.sourceDiagnostics?.length
          ? 'source-invalid'
          : (this.emptyReason ?? 'assembly-node-without-own-geometry'));
    }
    return result;
  }
}

export async function discoverGeometriesFromDevPath(
  devFilePath: string,
  files: Map<string, File>,
  parentTransform: number[],
  options: GeometryDiscoveryOptions = {},
): Promise<DiscoveredGeometries> {
  const traversal = new AssemblyDiscovery(files, options);
  const path = sourcePath(files, devFilePath);
  await traversal.device({
    path,
    transform: parentTransform,
    visited: new Set(),
    depth: 0,
    reference: '',
    assembly: '',
  });
  return traversal.finish(path);
}

function nodeMatrix(node: CbmNode, policy?: SourceMatrixPolicy) {
  // Virtual DEV children already contain a decoded transform from parseDev.
  const decoder = new SourceMatrixDecoder(
    node.entityName === 'DEV_SUBDEVICE' ? { mode: 'project-column-major' } : policy,
  );
  const matrix = node.transformMatrix && decoder.read(node.transformMatrix);
  decoder.finish();
  return matrix || IDENTITY_MATRIX.slice();
}

/**
 * 在 CBM 树中查找目标节点，并返回其父链累积变换矩阵。
 *
 * 用于 DEV_SUBDEVICE 虚拟节点：其自身 transformMatrix 仅含 SUBDEVICE 局部变换，
 * 需要补上乘以父 CBM 链累积矩阵后，才能作为 discoverGeometriesFromNode 的 root。
 *
 * @param root CBM 树根节点
 * @param targetPath 目标节点 path
 * @returns 父链累积矩阵（列主序，长度 16）；找不到返回单位矩阵
 */
export function computeCbmParentTransform(
  root: CbmNode | null,
  targetPath: string,
  policy?: SourceMatrixPolicy,
): number[] {
  if (!root) return IDENTITY_MATRIX.slice();

  function walk(node: CbmNode, parentTransform: number[]): number[] | null {
    const local = nodeMatrix(node, policy);
    const current = multiplyMatrices(parentTransform, local);

    if (node.path === targetPath) {
      // 返回父链累积矩阵（不含目标节点自身 local）
      return parentTransform;
    }

    for (const child of node.children) {
      const found = walk(child, current);
      if (found) return found;
    }
    return null;
  }

  return walk(root, IDENTITY_MATRIX.slice()) ?? IDENTITY_MATRIX.slice();
}

function matrix4(arr: number[]): THREE.Matrix4 {
  const m = new THREE.Matrix4();
  if (arr.length === 16) m.fromArray(arr);
  return m;
}

function multiplyMatrices(a: number[], b: number[]): number[] {
  return matrix4(a).multiply(matrix4(b)).toArray();
}

export function occurrenceGeometryKey(rootOccurrence: string, referencePath: string): string {
  return `raw:${rootOccurrence}${referencePath}`;
}

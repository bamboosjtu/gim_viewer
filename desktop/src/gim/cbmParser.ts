import type { DevDocument } from './geometry/ir.js';
import { getFileEntryResolver } from './entryResolver.js';
import { readGimText } from '../shared/textDecode.js';
import type { CbmNode, IfcEntry } from './types.js';
import { logger } from '../utils/logger.js';
import { resolveIfcModelId } from './modelIdentity.js';
import { stripIfcExtension } from './modelIdentity.js';
import { parseDev } from './geometry/devParser.js';
import {
  parseCbmDocument,
  SourceMatrixDecoder,
  type SourceMatrixPolicy,
} from '@gim/gim-sdk/parser';
import { normalizeEntityName } from '@gim/gim-primitives/entityName.js';
import { PARSER_LIMITS, parseBoundedCount } from '@gim/gim-primitives/parserLimits.js';
import { getFileByPath } from './fileLookup.js';
import {
  getFirstNonEmptyKv,
  resolveBaseFamilyReference,
  resolveBaseFamilyReferences,
} from './gimValueSemantics.js';
import { parseFamSections } from './famParser.js';
import { readCbmSourceDocument } from './cbmDocument.js';
import {
  sourceScalar,
  sourceReferenceFields,
  sourceDiagnostic,
  parseSourceDocument,
  type SourceDiagnostic,
} from './sourceDocument.js';

/**
 * 判断 SYSTEMNAME 值是否为无意义占位符（应跳过，不参与名称拼接）。
 *
 * GIM CBM 中常见的占位符：
 * - "其它" / "其他"（未分类）
 * - "-"（无值占位）
 * - "NULL" / "NULL1"（Bentley 导出空值占位，docs/schema/semantic-model.md）
 * - "&GN" 等 & 前缀占位（Bentley 导出未映射参数名）
 * - 空字符串
 */
function isPlaceholderSystemName(s: string): boolean {
  const t = s.trim();
  if (!t) return true;
  if (t === '其它' || t === '其他' || t === '-') return true;
  if (t.startsWith('&')) return true;
  if (/^null\d*$/i.test(t)) return true;
  return false;
}

/**
 * 从 CBM kv 提取可读名称（按优先级回退）。
 *
 * 优先级链（变电工程）：
 * 1. SYSTEMNAME1..N 拼接（过滤占位符"-"/"其它"/空值后，用 " / " 拼接）
 * 2. PARTNAME（部件名）
 * 3. SYSCLASSIFYNAME（系统分类编码，如 0AFD*002）— 编码可读性差，作为回退
 * 4. ENTITYNAME（如 F1System/F2System/F3System/F4System/PARTINDEX）
 * 5. 文件名（去 .cbm 后缀）
 *
 * 注意：F4System/PARTINDEX 设备层节点的名称会在 build() 中被 DEV SYMBOLNAME 覆盖。
 *
 * @param kv 已解析的键值表
 * @param path CBM 文件路径（用于提取文件名回退）
 */
export function readSubstationSystemNames(kv: Record<string, string>): string[] {
  const systemNames: string[] = [];
  for (const key of Object.keys(kv)
    .filter((key) => /^SYSTEMNAME\d+$/i.test(key))
    .sort((a, b) => Number(a.match(/\d+$/)![0]) - Number(b.match(/\d+$/)![0]))) {
    const sn = getFirstNonEmptyKv(kv, [key]);
    if (sn && !isPlaceholderSystemName(sn)) systemNames.push(sn.trim());
  }
  return systemNames;
}

function extractDisplayName(
  kv: Record<string, string>,
  path: string,
): { name: string; systemNames: string[] } {
  const systemNames = readSubstationSystemNames(kv);

  const rawPartName = getFirstNonEmptyKv(kv, ['PARTNAME']);
  // PARTNAME 占位符（如 Bentley 导出的 "&GN"）不参与名称回退
  const partName = isPlaceholderSystemName(rawPartName) ? '' : rawPartName.trim();
  const sysClassifyName = getFirstNonEmptyKv(kv, ['SYSCLASSIFYNAME']);
  // ENTITYNAME 大小写三态实证（PartIndex/F4SYSTEM 等），统一归一化（docs/schema/semantic-model.md）
  const entityName = normalizeEntityName(getFirstNonEmptyKv(kv, ['ENTITYNAME']));
  const fileName = path
    .split('/')
    .pop()!
    .replace(/\.cbm$/i, '');

  let name: string;
  if (systemNames.length > 0) {
    name = systemNames.join(' / ');
  } else if (partName) {
    name = partName;
  } else if (sysClassifyName) {
    name = sysClassifyName;
  } else if (entityName) {
    name = entityName;
  } else {
    name = fileName;
  }

  return { name, systemNames };
}

/**
 * 判断节点是否为设备层节点（F4System 或 PARTINDEX），其名称应优先用 DEV SYMBOLNAME。
 *
 * - F4System：变电设备层（一次/二次设备）
 * - PARTINDEX：部件索引层（最底层，设备内部件）
 * - DEV_SUBDEVICE：DEV SUBDEVICES 展开的虚拟子设备节点
 */
function isDeviceLayer(entityName: string): boolean {
  return (
    entityName === 'F4System' ||
    entityName === 'PARTINDEX' ||
    entityName === 'DEV_SUBDEVICE' ||
    entityName.toLowerCase() === 'device'
  );
}

type DevDocumentReader = (path: string) => Promise<DevDocument | null>;

/**
 * 为 F3System 节点生成区分性后缀（方案 B：F4 子节点信息反推）。
 *
 * 当 F3 的方案 A 名称（过滤占位符后的 SYSTEMNAME 拼接）缺乏区分度时，
 * 遍历其 F4 子节点收集设备名/IFC 文件名，生成 `（含XXX等）` 后缀。
 *
 * 规则：
 * - 设备入口优先：收集 F4 子节点的 devSymbolName
 * - 无设备名时用 IFC 文件名：去 `.ifc` 后缀，去重
 * - 取前 3 个，用 `、` 连接，末尾加 `等`
 * - 若方案 A 名称已含足够信息（SYSTEMNAME3 非"其它"），不追加后缀
 *
 * @param baseName 方案 A 过滤后的名称
 * @param children F3 的子节点列表（已构建完成）
 * @returns 追加后缀后的名称，或原名称（无需追加时）
 */
function enhanceF3Name(baseName: string, children: CbmNode[]): string {
  // 判断是否需要增强：SYSTEMNAME 拼接结果末尾含"其它"或名称较短时需要
  // 方案 A 已过滤"其它"，所以 baseName 中不包含"其它"
  // 但如果 systemNames 过滤后为空（全是占位符），baseName 会回退到 SYSCLASSIFYNAME 编码，此时需要增强
  // 或者 baseName 是编码格式（如 0SAZ*001），也需要增强
  // 简单判断：如果 baseName 含 "*"（编码特征）或长度较短，则尝试增强
  const isCodeLike = /\*/.test(baseName) || /^[\d]/.test(baseName);
  if (!isCodeLike && baseName.length > 6) {
    // 名称已足够可读（如"交流电气系统 / 跨电压等级系统 / 调度数据网"），不追加
    return baseName;
  }

  // 收集子节点信息
  const deviceNames: string[] = [];
  const ifcNames: string[] = [];
  const ifcNameSet = new Set<string>();

  for (const child of children) {
    // 跳过 DEV_SUBDEVICE 虚拟子节点（非 F4 原生子节点）
    if (child.entityName === 'DEV_SUBDEVICE') continue;

    if (child.devSymbolName) {
      deviceNames.push(child.devSymbolName);
    } else if (child.ifcFile) {
      const ifcName = child.ifcFile.replace(/\.ifc$/i, '');
      if (!ifcNameSet.has(ifcName)) {
        ifcNameSet.add(ifcName);
        ifcNames.push(ifcName);
      }
    }
  }

  // 设备名优先
  const suffixes = deviceNames.length > 0 ? deviceNames : ifcNames;
  if (suffixes.length === 0) return baseName;

  // 取前 3 个
  const top = suffixes.slice(0, 3);
  const suffix = top.join('、') + (suffixes.length > 3 ? '等' : '');
  return `${baseName}（含${suffix}）`;
}

function createDevReader(
  files: Map<string, File>,
  policy: () => SourceMatrixPolicy,
): DevDocumentReader {
  // A DEV source may occur under many CBMs/assemblies. Share the in-flight
  // read/parse as well as the completed document for this tree build only.
  const devDocuments = new Map<string, Promise<DevDocument | null>>();
  return (path) => {
    const key = path.replace(/\\/g, '/').toLowerCase();
    let pending = devDocuments.get(key);
    if (!pending) {
      pending = (async () => {
        const file = getFileByPath(files, path);
        if (!file) return null;
        try {
          return parseDev(await readGimText(file), path, policy());
        } catch {
          return null;
        }
      })();
      devDocuments.set(key, pending);
    }
    return pending;
  };
}

function collectCbmConflicts(
  document: ReturnType<typeof parseSourceDocument>,
  devEntry: boolean,
  sourceDiagnostics: SourceDiagnostic[],
) {
  // Report every conflicting scalar once, preserving the rows for inspection.
  for (const key of new Set(document.fields.map((field) => field.keys[0].toUpperCase()))) {
    if (key === 'SUBSYSTEM') continue;
    if (devEntry && /^TRANSFORMMATRIX\d+$/.test(key)) continue;
    const scalar = sourceScalar(document, key);
    if (scalar.status === 'ambiguous')
      sourceDiagnostics.push(sourceDiagnostic(document, key, scalar.fields));
  }
}

function childCbmReferences(
  document: ReturnType<typeof parseSourceDocument>,
  devEntry: boolean,
  kv: Parameters<typeof getFirstNonEmptyKv>[0],
) {
  // Counts still enforce quotas; actual source rows define the edges in all consumers.
  parseBoundedCount(getFirstNonEmptyKv(kv, ['SUBSYSTEMS.NUM']), 'SUBSYSTEMS.NUM');
  if (!devEntry) parseBoundedCount(getFirstNonEmptyKv(kv, ['SUBDEVICES.NUM']), 'SUBDEVICES.NUM');
  return sourceReferenceFields(
    document,
    devEntry ? /^SUBSYSTEM\d*$/i : /^(?:SUBSYSTEM\d*|SUBDEVICE\d+)$/i,
  )
    .filter((field) => /\.cbm$/i.test(field.value))
    .map((field) => field.value);
}

/** 从文件集合递归构建 CBM 层级树（含 DEV SYMBOLNAME 回填与 SUBDEVICES 展开） */
export async function buildCbmTree(
  files: Map<string, File>,
  projectTypeName?: string,
  equipmentEntry?: string,
  matrixMode?: SourceMatrixPolicy['mode'],
): Promise<CbmNode | null> {
  const resolve = getFileEntryResolver(files);
  const reference = (ref: string, owner = ''): string => {
    const path = resolve(ref, owner);
    if (!path) logger.warn('[CBM] 引用缺失或歧义', { ref, owner });
    return path ?? '';
  };
  let policy: SourceMatrixPolicy = { mode: matrixMode };
  const visited = new Set<string>();
  const nodeBudget = { count: 0 };
  const readDevDocument = createDevReader(files, () => policy);

  async function resolveNodeDisplayMetadata(
    p: string,
    kv: Parameters<typeof extractDisplayName>[0],
    en: string,
    devPath: string,
    sourceDiagnostics: SourceDiagnostic[],
  ) {
    const { name: initialName, systemNames } = extractDisplayName(kv, p);
    let name = initialName;
    const cn = getFirstNonEmptyKv(kv, ['SYSCLASSIFYNAME', 'PARTNAME']);

    // 读取 DEV SYMBOLNAME/TYPE（回填到节点，供 getNodeDisplayName 使用）
    let devSymbolName = '';
    let devType = '';
    if (devPath) {
      const info = await readDevDocument(reference(devPath, p) || normalizeDevReference(devPath));
      if (!info)
        sourceDiagnostics.push({
          kind: 'read-failed',
          path: devPath,
          field: 'OBJECTMODELPOINTER',
          lines: [],
          values: [devPath],
        });
      if (info?.sourceDiagnostics) sourceDiagnostics.push(...info.sourceDiagnostics);
      if (info) {
        devSymbolName = info.symbolName;
        devType = info.type;
        // 设备层节点（F4System/PARTINDEX）优先用 DEV SYMBOLNAME 作为节点名称
        // 这比 SYSCLASSIFYNAME 编码（如 CAH*006）可读得多
        if (isDeviceLayer(en) && devSymbolName && systemNames.length === 0) {
          name = devSymbolName;
        }
      }
    }

    // F1System 根节点：显示工程类型名（如"变电工程"/"建筑工程"）
    if (en === 'F1System' && projectTypeName) {
      name = projectTypeName;
    }

    // Family sidecars may provide the only readable name (also for PARTINDEX).
    // Do not interpret classification codes as a standard discipline vocabulary.
    for (const ref of systemNames.length === 0 || en === 'PARTINDEX'
      ? resolveBaseFamilyReferences(kv)
      : []) {
      const famPath = ref.path.replace(/\\/g, '/');
      const famFile = getFileByPath(files, reference(famPath, p));
      if (!famFile) continue;
      let sections;
      try {
        sections = parseFamSections(await readGimText(famFile));
      } catch {
        continue;
      }
      const values = [...sections.values()].flatMap((section) => [...section.entries()]);
      const readable = [
        '工程中名称',
        '系统名称',
        '设备名称',
        'ShowName',
        'LevelName',
        'NAME',
        '名称',
      ]
        .map(
          (key) =>
            values.find(
              ([k, v]) => k.toUpperCase() === key.toUpperCase() && !isPlaceholderSystemName(v),
            )?.[1],
        )
        .find(Boolean);
      if (readable && (systemNames.length === 0 || en === 'PARTINDEX')) {
        name = readable;
        break;
      }
    }

    return { name, systemNames, cn, devSymbolName, devType };
  }

  async function build(p: string, depth = 0): Promise<CbmNode | null> {
    if (depth > PARSER_LIMITS.maxRecursionDepth) {
      throw new Error(`CBM 引用递归深度超过 ${PARSER_LIMITS.maxRecursionDepth}`);
    }
    const normalizedPath = p.replace(/\\/g, '/');
    const visitKey = normalizedPath.toLowerCase();
    if (visited.has(visitKey)) return null;
    visited.add(visitKey);
    const f = getFileByPath(files, p);
    if (!f) return null;
    nodeBudget.count++;
    if (nodeBudget.count > PARSER_LIMITS.maxCbmNodes) {
      throw new Error(`CBM 节点数超过安全上限 ${PARSER_LIMITS.maxCbmNodes}`);
    }
    const sourceDiagnostics: SourceDiagnostic[] = [];
    let document;
    try {
      document = await readCbmSourceDocument(f, p, true);
    } catch {
      document = parseSourceDocument(p, '');
      sourceDiagnostics.push({ kind: 'read-failed', path: p, field: '', lines: [], values: [] });
    }
    const record = parseCbmDocument(document);
    const kv = record.properties;
    const devEntry = p === equipmentEntry && /\.dev$/i.test(p);
    collectCbmConflicts(document, devEntry, sourceDiagnostics);
    if (p === equipmentEntry && !devEntry && kv.TRANSFORMMATRIX) {
      const decoder = new SourceMatrixDecoder(policy);
      decoder.read(kv.TRANSFORMMATRIX);
      policy = { mode: matrixMode, inherited: decoder.finish() };
    }
    const en = devEntry ? 'Device' : record.entityName;
    const devPath = devEntry ? normalizedPath : record.objectModelPointer;
    const {
      name: baseName,
      systemNames,
      cn,
      devSymbolName,
      devType,
    } = await resolveNodeDisplayMetadata(p, kv, en, devPath, sourceDiagnostics);
    let name = baseName;

    const children: CbmNode[] = [];
    // 大工程（B1-4 的 F3 下 15,526 个 F4）逐个子节点 await 会把 DEV 元数据
    // 读取串行化到数十秒。兄弟节点相互独立，限制并发读取后在内存中按原顺序
    // 组装，visited/nodeBudget 仍是同步更新。
    const buildSiblings = async (refs: string[]): Promise<CbmNode[]> => {
      if (refs.length === 0) return [];
      const results = new Array<CbmNode | null>(refs.length).fill(null);
      let next = 0;
      const workers = Array.from({ length: Math.min(32, refs.length) }, async () => {
        while (true) {
          const index = next++;
          if (index >= refs.length) return;
          results[index] = await build(reference(refs[index], p), depth + 1);
        }
      });
      await Promise.all(workers);
      return results.filter((node): node is CbmNode => node != null);
    };

    const refs = childCbmReferences(document, devEntry, kv);
    children.push(...(await buildSiblings(refs)));

    // 4. 方向 B：若此节点有 devPath，展开 DEV SUBDEVICES 块为虚拟子节点
    let devExpanded = false;
    if (devPath) {
      const devChildren = await expandDevSubDevices(
        reference(devPath, p) || devPath,
        files,
        p,
        readDevDocument,
        undefined,
        depth + 1,
        nodeBudget,
        sourceDiagnostics,
      );
      if (devChildren.length > 0) {
        children.push(...devChildren);
        devExpanded = true;
      }
    }

    // F3System：方案 B — 收集 F4 子节点信息生成区分性后缀
    // 子节点（F4）已在上方构建完成，可直接读取 devSymbolName / ifcFile
    if (en === 'F3System' && children.length > 0) {
      name = enhanceF3Name(name, children);
    }

    return {
      ...(sourceDiagnostics.length ||
      document.fields.filter((field) => /^SUBSYSTEM$/i.test(field.keys[0])).length > 1
        ? { sourceFields: document.fields }
        : {}),
      ...(sourceDiagnostics.length ? { sourceDiagnostics } : {}),
      rawProperties: kv,
      path: p,
      name,
      entityName: en,
      children,
      famPath: resolveBaseFamilyReference(kv),
      devPath,
      ifcFile: getFirstNonEmptyKv(kv, ['IFCFILE']),
      ifcGuid: getFirstNonEmptyKv(kv, ['IFCGUID']).replace(/\$+$/, '').trim(),
      classifyName: cn,
      transformMatrix: getFirstNonEmptyKv(kv, ['TRANSFORMMATRIX']),
      systemNames,
      devSymbolName,
      devType,
      devExpanded,
    };
  }

  const entryPath = equipmentEntry ?? reference('project.cbm');
  if (!entryPath) return null;
  return build(entryPath);
}

/**
 * 解析 DEV 文件，展开 SUBDEVICES 块为 CBM 子节点（方向 B）。
 *
 * @param devPath 当前节点的 OBJECTMODELPOINTER（DEV 文件名）
 * @param files GIM 解压文件集合
 * @param parentCbmPath 父 CBM 节点路径（用于生成虚拟子节点 path）
 * @param readDevDocument 当前树构建共享的 DEV 文档读取器
 * @param devVisited 循环引用防护
 * @returns 虚拟 CbmNode 列表
 */
async function expandDevSubDevices(
  devPath: string,
  files: Map<string, File>,
  parentCbmPath: string,
  readDevDocument: DevDocumentReader,
  devVisited?: Set<string>,
  depth = 0,
  nodeBudget: { count: number } = { count: 0 },
  diagnostics?: SourceDiagnostic[],
): Promise<CbmNode[]> {
  if (depth > PARSER_LIMITS.maxRecursionDepth) {
    throw new Error(`DEV 子设备递归深度超过 ${PARSER_LIMITS.maxRecursionDepth}`);
  }
  if (!devVisited) devVisited = new Set<string>();

  const normalizedDevPath =
    getFileEntryResolver(files)(devPath, parentCbmPath) ?? normalizeDevReference(devPath);
  const devVisitKey = normalizedDevPath.toLowerCase();
  if (devVisited.has(devVisitKey)) return [];
  devVisited.add(devVisitKey);

  const devDoc = await readDevDocument(normalizedDevPath);
  if (!devDoc) return [];

  const children: CbmNode[] = [];
  for (let i = 0; i < devDoc.subDevices.length; i++) {
    nodeBudget.count++;
    if (nodeBudget.count > PARSER_LIMITS.maxCbmNodes) {
      throw new Error(`CBM 节点数超过安全上限 ${PARSER_LIMITS.maxCbmNodes}`);
    }
    const subDevice = devDoc.subDevices[i];
    const childDevPath = subDevice.devPath;
    const normalizedChildDevPath =
      getFileEntryResolver(files)(childDevPath, parentCbmPath) ??
      normalizeDevReference(childDevPath);
    const virtualPath = `${parentCbmPath}#dev:${subDevice.sourceIndex}:${childDevPath}`;

    // 从缓存获取子 DEV 的 SYMBOLNAME/TYPE
    let childSymbolName = '';
    let childType = '';
    let grandChildren: CbmNode[] = [];
    try {
      const childInfo = await readDevDocument(normalizedChildDevPath);
      if (childInfo) {
        childSymbolName = childInfo.symbolName;
        childType = childInfo.type;
      } else {
        diagnostics?.push({
          kind: 'read-failed',
          path: childDevPath,
          field: 'OBJECTMODELPOINTER',
          lines: [],
          values: [childDevPath],
        });
      }
      // 递归展开孙 SUBDEVICES。
      // 每个 sibling 需要独立 visited 分支；同一个 child DEV 可被多次实例化，
      // 但矩阵不同，不能因为同名 DEV 被前一个 sibling 访问过就跳过。
      grandChildren = await expandDevSubDevices(
        childDevPath,
        files,
        virtualPath,
        readDevDocument,
        new Set(devVisited),
        depth + 1,
        nodeBudget,
        diagnostics,
      );
    } catch (error) {
      // 保留失败原因：子 DEV 不能无声消失，否则与源本来没有子设备无法区分。
      diagnostics?.push({
        kind: 'read-failed',
        path: childDevPath,
        field: 'SUBDEVICES',
        lines: [],
        values: [error instanceof Error ? error.message : childDevPath],
      });
    }

    // 虚拟子节点名称：SYMBOLNAME > TYPE > devPath 文件名
    const childName = childSymbolName || childType || childDevPath.replace(/\.dev$/i, '');

    // 关键：虚拟子节点的 transformMatrix 必须携带 SUBDEVICE.transformMatrix，
    // 否则 collectCbmDeviceInstances 累积 CBM 树变换时会丢失 SUBDEVICE 变换，
    // 导致嵌套 DEV 中的 MOD 位置错误（跑到建筑之外）。
    // 此前为空字符串，会在以下三条路径同时出错：
    // 1. 自动加载：collectCbmDeviceInstances → discoverGeometriesFromNode → rootTransform 缺失 SUBDEVICE
    // 2. DB 直通：cbm_node.transform_matrix=NULL → cumulative_cbm_matrix 缺失 SUBDEVICE
    //    （BFS 路径会补充正确实例，但同一 DEV 会得到两个不同 placement，产生重复几何）
    // 3. 节点点击：loadModStlForNode → discoverGeometriesFromNode → rootTransform 缺失 SUBDEVICE
    const childTransformMatrix =
      subDevice.transformMatrix.length === 16 ? subDevice.transformMatrix.join(',') : '';

    children.push({
      ...(devDoc.sourceDiagnostics?.length ? { sourceDiagnostics: devDoc.sourceDiagnostics } : {}),
      path: virtualPath,
      name: childName,
      entityName: 'DEV_SUBDEVICE',
      children: grandChildren,
      famPath: '',
      devPath: childDevPath,
      ifcFile: '',
      ifcGuid: '',
      classifyName: '',
      transformMatrix: childTransformMatrix,
      systemNames: [],
      devSymbolName: childSymbolName,
      devType: childType,
      devExpanded: true,
    });
  }

  return children;
}

/** DEV 引用只规范分隔符和目录前缀，lookup identity 另按大小写不敏感处理。 */
function normalizeDevReference(path: string): string {
  const normalized = path.replace(/\\/g, '/');
  return normalized.toLowerCase().startsWith('dev/') ? normalized : `DEV/${normalized}`;
}

/** 构建 CBM 文件名 → CbmNode 索引 */
export function buildCbmNodeIndex(node: CbmNode | null): Map<string, CbmNode> {
  const index = new Map<string, CbmNode>();
  function walk(n: CbmNode) {
    const fileName = n.path.split('/').pop() || '';
    if (fileName) index.set(fileName, n);
    for (const child of n.children) walk(child);
  }
  if (node) walk(node);
  return index;
}

/** 收集节点及其后代的所有 IFC 引用 → Map<modelId, Set<ifcGuid>> */
export function collectIfcRefs(
  node: CbmNode,
  ifcEntries: readonly IfcEntry[] = [],
): Map<string, Set<string>> {
  const refs = new Map<string, Set<string>>();
  function walk(n: CbmNode) {
    if (n.ifcFile && n.ifcGuid) {
      const modelId =
        resolveIfcModelId(n.ifcFile, ifcEntries) ??
        (ifcEntries.length === 0
          ? stripIfcExtension(n.ifcFile.split(/[\\/]/).pop() || n.ifcFile)
          : n.ifcFile.startsWith('ifc_')
            ? n.ifcFile
            : '');
      // 重复 basename 且引用不含目录时不猜测模型，避免把 GUID 高亮到错误 IFC。
      if (!modelId) {
        for (const child of n.children) walk(child);
        return;
      }
      if (!refs.has(modelId)) refs.set(modelId, new Set());
      refs.get(modelId)!.add(n.ifcGuid);
    }
    for (const child of n.children) walk(child);
  }
  walk(node);
  return refs;
}

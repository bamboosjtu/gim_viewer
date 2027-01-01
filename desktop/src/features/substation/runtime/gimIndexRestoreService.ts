import type { AppState } from '../../../app/state.js';
import type { CbmNode, FileDevEntry, IfcEntry } from '../../../gim/types.js';
import type { GimIndexResult } from '@desktop/database.js';
import { indexCbmNodes } from '../../../gim/gimIndexer.js';
import { yieldWarmWork } from './warmWork.js';
import { readSubstationSystemNames } from '../../../gim/cbmParser.js';
import { getFirstNonEmptyKv, isGimEmptyValue } from '../../../gim/gimValueSemantics.js';
import {
  substationDevIdentity,
  type SubstationCapabilitySummary,
} from '../../../gim/substationEvidence.js';

/**
 * 从 SQLite 读取的 GIM 索引恢复到 AppState。
 *
 * 恢复内容：
 * - currentFiles = null（缓存命中时不持有原始文件）
 * - currentIfcEntries
 * - cachedIfcPaths
 * - currentCbmTree（从扁平节点重建树形）
 * - ifcGuidIndex / cbmNodeIndex
 * - fileDevRelations
 * - deviceToIfcFile
 * - cachedFamProperties / cachedDevProperties（基础属性缓存）
 */
export function restoreGimIndexToState(
  state: AppState,
  index: GimIndexResult,
  restoreFam = true,
  prepared?: ReturnType<typeof readCore>,
): void {
  const data = prepared ?? readCore(index);
  state.currentFiles = null;
  state.substationEntryPaths = data.paths;
  state.substationEntrySizes = data.sizes;
  state.substationCapabilities = data.capabilities;
  state.currentIfcEntries = data.ifcEntries;
  state.properties.cachedIfcPaths = data.cached;
  state.currentCbmTree = data.tree;
  state.ifcGuidIndex = data.ifcGuidIndex;
  state.cbmNodeIndex = data.cbmNodeIndex;
  state.fileDevRelations = data.relations;
  state.deviceToIfcFile = data.devices;
  state.properties.cachedDevProperties = data.properties;

  // 8. 恢复 cachedFamProperties: sourcePath → sectionName → key → value
  if (restoreFam) {
    const populated = new Set(
      index.fam_properties.map((row) => row.source_path.replace(/\\/g, '/').toLowerCase()),
    );
    const emptyFamilies = index.entries.flatMap(({ entry_path: path }) =>
      /\.fam$/i.test(path) && !populated.has(path.replace(/\\/g, '/').toLowerCase()) ? [path] : [],
    );
    state.properties.restoreFamProperties(index.fam_properties, emptyFamilies);
  }
}
function readCore(index: GimIndexResult) {
  const steps = coreSteps(index);
  let next = steps.next();
  while (!next.done) next = steps.next();
  return next.value;
}

export async function prepareWarmCore(index: GimIndexResult, current: () => boolean) {
  const steps = coreSteps(index);
  let until = performance.now() + 4;
  for (;;) {
    if (!current()) throw Error('工程已切换');
    const next = steps.next();
    if (next.done) return next.value;
    if (performance.now() >= until) {
      await yieldWarmWork();
      until = performance.now() + 4;
    }
  }
}
function* coreSteps(index: GimIndexResult) {
  const paths: string[] = [],
    sizes = new Map<string, number>(),
    cached = new Map<string, string>();
  let n = 0;
  for (const e of index.entries) {
    paths.push(e.entry_path);
    sizes.set(e.entry_path, e.file_size);
    if (e.entry_type === 'IFC' && e.local_cache_path) cached.set(e.entry_path, e.local_cache_path);
    if ((++n & 511) === 0) yield;
  }
  let capabilities: SubstationCapabilitySummary | null = null;
  try {
    if (index.capability_summary_json)
      capabilities = JSON.parse(index.capability_summary_json) as SubstationCapabilitySummary;
  } catch {
    /* Optional summary is independent of geometry. */
  }
  const ifcEntries: IfcEntry[] = index.ifc_models.map((m) => ({
    name: m.name,
    path: m.entry_path,
    modelId: m.model_id,
  }));
  const properties = yield* warmProperties(index);
  const tree = yield* cbmSteps(index);
  const { cbmNodeIndex, ifcGuidIndex } = yield* indexCbmNodes(tree, ifcEntries);
  const relations = yield* rebuildFileDevRelations(index),
    devices = new Map<string, string>();
  for (const entry of relations) {
    if (!entry.modelId || !/\.ifc$/i.test(entry.ifcFile)) continue;
    for (const dev of entry.deviceCbms) {
      devices.set(dev, entry.modelId);
      if ((++n & 511) === 0) yield;
    }
  }
  return {
    paths,
    sizes,
    cached,
    capabilities,
    ifcEntries,
    properties,
    tree,
    cbmNodeIndex,
    ifcGuidIndex,
    relations,
    devices,
  };
}
function* cbmSteps(index: GimIndexResult): Generator<void, CbmNode | null> {
  let count = 0;
  if (index.cbm_nodes.length === 0) return null;

  // 节点 + parent_key + sort_order
  interface NodeWrap {
    node: CbmNode;
    parentKey: string | null;
    sortOrder: number;
  }

  const map = new Map<string, NodeWrap>();
  const devMetadata = new Map<string, Record<string, string>>();
  for (const property of index.dev_properties) {
    if ((++count & 255) === 0) yield;
    const key = substationDevIdentity(property.dev_path);
    const kv = devMetadata.get(key) ?? {};
    if (property.prop_value != null) kv[property.prop_key] = property.prop_value;
    devMetadata.set(key, kv);
  }
  for (const r of index.cbm_nodes) {
    if ((++count & 255) === 0) yield;
    const node = restoreNode(r, devMetadata);
    map.set(r.node_key, {
      node,
      parentKey: r.parent_key,
      sortOrder: r.sort_order,
    });
  }

  // 挂载 children

  const rootlessNodes: CbmNode[] = [];
  for (const wrap of map.values()) {
    if ((++count & 255) === 0) yield;
    if (wrap.parentKey && map.has(wrap.parentKey)) {
      map.get(wrap.parentKey)!.node.children.push(wrap.node);
    } else {
      // parent_key 为 null 或找不到父节点 → 作为根候选
      rootlessNodes.push(wrap.node);
    }
  }

  // 同级 children 按 sort_order 排序
  for (const wrap of map.values()) {
    if ((++count & 255) === 0) yield;
    wrap.node.children.sort((a, b) => {
      const aWrap = map.get(a.path);
      const bWrap = map.get(b.path);
      return (aWrap?.sortOrder ?? 0) - (bWrap?.sortOrder ?? 0);
    });
  }

  return rootOf(rootlessNodes);
}

/** 从扁平 file_dev_entries 重建 FileDevEntry[] */
function* rebuildFileDevRelations(index: GimIndexResult): Generator<void, FileDevEntry[]> {
  let n = 0;
  // 按 model_id + ifc_name + ifc_file 分组
  const groupMap = new Map<
    string,
    {
      sourceDesignFile?: string;
      modelId: string;
      ifcName: string;
      ifcFile: string;
      deviceCount: number;
      deviceCbms: { cbm: string; sortOrder: number }[];
    }
  >();

  for (const r of index.file_dev_entries) {
    if ((++n & 511) === 0) yield;
    const key = `${r.model_id}\u0000${r.ifc_name}\u0000${r.ifc_file}\u0000${r.source_design_file ?? ''}`;
    let g = groupMap.get(key);
    if (!g) {
      g = {
        sourceDesignFile: r.source_design_file ?? undefined,
        modelId: r.model_id,
        ifcName: r.ifc_name,
        ifcFile: r.ifc_file,
        deviceCount: r.device_count,
        deviceCbms: [],
      };
      groupMap.set(key, g);
    }
    if (r.device_cbm) g.deviceCbms.push({ cbm: r.device_cbm, sortOrder: r.sort_order });
  }

  const result: FileDevEntry[] = [];
  for (const g of groupMap.values()) {
    if ((++n & 511) === 0) yield;
    g.deviceCbms.sort((a, b) => a.sortOrder - b.sortOrder);
    result.push({
      ...(g.sourceDesignFile !== undefined ? { sourceDesignFile: g.sourceDesignFile } : {}),
      modelId: g.modelId,
      ifcName: g.ifcName,
      ifcFile: g.ifcFile,
      deviceCount: g.deviceCount,
      deviceCbms: g.deviceCbms.map((d) => d.cbm),
    });
  }
  return result;
}

function parseRawProperties(json: string | null | undefined): Record<string, string> | undefined {
  if (!json) return undefined;
  try {
    const parsed: unknown = JSON.parse(json);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return undefined;
    return Object.fromEntries(
      Object.entries(parsed).filter(([, value]) => typeof value === 'string'),
    );
  } catch {
    return undefined;
  }
}

function restoreNode(
  r: GimIndexResult['cbm_nodes'][number],
  devMetadata: Map<string, Record<string, string>>,
): CbmNode {
  const rawProperties = parseRawProperties(r.raw_properties_json);
  const devProperties = devMetadata.get(substationDevIdentity(r.dev_path ?? '')) ?? {};
  return {
    rawProperties,
    path: r.path,
    name: r.name,
    entityName: r.entity_name || '',
    children: [],
    famPath: r.fam_path || '',
    devPath: r.dev_path || '',
    ifcFile: r.ifc_file || '',
    ifcGuid: r.ifc_guid || '',
    classifyName: r.classify_name || '',
    transformMatrix: r.transform_matrix || '',
    systemNames: readSubstationSystemNames(rawProperties ?? {}),
    devSymbolName: getFirstNonEmptyKv(devProperties, ['SYMBOLNAME']),
    devType: getFirstNonEmptyKv(devProperties, ['TYPE', 'DEVICETYPE']),
    devExpanded: false,
  };
}

function rootOf(rootlessNodes: CbmNode[]) {
  let rootCandidate: CbmNode | null = null;
  // root 优先 path === 'CBM/project.cbm'
  for (const n of rootlessNodes) {
    if (n.path === 'CBM/project.cbm') {
      rootCandidate = n;
      break;
    }
  }
  if (!rootCandidate && rootlessNodes.length > 0) {
    rootCandidate = rootlessNodes[0];
  }

  return rootCandidate;
}

function* warmProperties(index: GimIndexResult) {
  let n = 0;
  const properties = new Map<string, Record<string, string>>();
  for (const dp of index.dev_properties) {
    let kv = properties.get(dp.dev_path);
    if (!kv) {
      kv = {};
      properties.set(dp.dev_path, kv);
    }
    if (!isGimEmptyValue(dp.prop_value) && typeof dp.prop_value === 'string')
      kv[dp.prop_key] = dp.prop_value;
    if ((++n & 511) === 0) yield;
  }
  return properties;
}

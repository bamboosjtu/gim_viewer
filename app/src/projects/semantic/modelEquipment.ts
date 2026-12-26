import {
  parseCbmText,
  SourceMatrixDecoder,
  parseDev,
  parseFamDocument,
} from "@gim/gim-sdk/parser";
import {
  createEntryIndex,
  resolveBaseFamilyReferences,
} from "@gim/gim-sdk/source";
import { PARSER_LIMITS } from "@gim/gim-primitives/parserLimits.js";
import { identityPlacement } from "@gim/gim-sdk/geometry";
import {
  cachedDomain,
  checkModelSignal,
  queryTrees,
  type NavNode,
} from "./modelQuery";
import type { Detail, MobileModel, MobileModelInput } from "./modelTypes";
import type { MobileScenePlan } from "./scenePlan";

interface EquipmentNode extends NavNode {
  paths: string[];
  families: string[];
  devType?: string;
  slot?: number;
  placement: readonly number[];
}
interface Assembly {
  root: string;
  nodes: Map<string, EquipmentNode>;
  devDocuments: number;
  diagnostics: string[];
  issues: number;
  retry: boolean;
  rootMatrix?: number[];
  matrixLayout?: import("@gim/gim-sdk/parser").MatrixLayout;
}

class EquipmentAssembly {
  private readonly index;
  private readonly docs = new Map<
    string,
    Promise<ReturnType<typeof parseDev>>
  >();
  private readonly active = new Set<string>();
  private readonly result: Assembly;
  constructor(
    private readonly input: MobileModelInput,
    root: string,
  ) {
    this.index = createEntryIndex(input.entries.map((e) => e.path));
    this.result = {
      root,
      nodes: new Map(),
      devDocuments: 0,
      diagnostics: [],
      issues: 0,
      retry: false,
    };
  }
  private warn(message: string) {
    this.result.issues++;
    if (this.result.diagnostics.length < 40)
      this.result.diagnostics.push(message);
  }
  private resolve(ref: string, owner: string) {
    const path = this.index.resolve(ref, owner);
    if (!path) this.warn(owner + " · 缺失或歧义引用 " + ref);
    return path;
  }
  private read(path: string) {
    let task = this.docs.get(path);
    if (!task) {
      task = this.input
        .readText(path)
        .then((text) =>
          parseDev(text, path, { inherited: this.result.matrixLayout }),
        );
      this.docs.set(path, task);
    }
    return task;
  }
  async build() {
    const { root } = this.result;
    let dev: string | null = root;
    const roots: string[] = [];
    if (/\.cbm$/i.test(root)) {
      const cbm = parseCbmText(await this.input.readText(root), root);
      const raw = cbm.properties.TRANSFORMMATRIX;
      if (raw !== undefined) {
        const decoder = new SourceMatrixDecoder();
        const matrix = decoder.read(raw);
        this.result.matrixLayout = decoder.finish();
        if (matrix) this.result.rootMatrix = matrix;
        else this.warn(root + " · 无效放置矩阵");
      }
      for (const f of resolveBaseFamilyReferences(cbm.properties)) {
        const path = this.resolve(f.path, root);
        if (path) roots.push(path);
      }
      dev = this.resolve(cbm.objectModelPointer, root);
    }
    await this.visit(root, dev);
    const first = this.result.nodes.get(root)!;
    if (root !== dev) first.paths.unshift(root);
    first.families.push(...roots);
    this.result.devDocuments = this.docs.size;
    return this.result;
  }
  private async visit(
    key: string,
    path: string | null,
    parent?: EquipmentNode,
    slot?: number,
    placement: readonly number[] = [],
  ) {
    checkModelSignal(this.input.signal);
    if (this.result.nodes.size >= PARSER_LIMITS.maxCbmNodes) {
      this.warn("装配实例达到资源限制");
      return;
    }
    const node: EquipmentNode = {
      key,
      sourceId: key,
      parent: parent?.key,
      title: path || "未解析装配",
      children: [],
      slot,
      placement,
      documentPath: path ?? undefined,
      paths: path ? [path] : [],
      families: [],
    };
    this.result.nodes.set(key, node);
    parent?.children.push(key);
    if (!path) return;
    if (
      this.active.has(path) ||
      this.active.size >= PARSER_LIMITS.maxRecursionDepth
    ) {
      this.warn(path + " · 循环或深度限制");
      return;
    }
    let doc: ReturnType<typeof parseDev>;
    try {
      doc = await this.read(path);
    } catch (error) {
      checkModelSignal(this.input.signal);
      this.warn(path + " · " + String(error));
      this.result.retry = true;
      return;
    }
    this.populate(node, path, doc);
    const edges = doc.subDevices.map((sub) => ({
      sub,
      path: this.resolve(sub.devPath, path),
    }));
    this.input.prefetchDocuments?.(
      edges.flatMap((e) => (e.path ? [e.path] : [])),
    );
    this.active.add(path);
    try {
      for (const edge of edges) {
        if (this.result.nodes.size >= PARSER_LIMITS.maxCbmNodes) {
          this.warn("装配实例达到资源限制");
          break;
        }
        await this.visit(
          key + "/sub:" + edge.sub.sourceIndex,
          edge.path,
          node,
          edge.sub.sourceIndex,
          edge.sub.transformMatrix,
        );
      }
    } finally {
      this.active.delete(path);
    }
  }

  private populate(
    node: EquipmentNode,
    path: string,
    doc: ReturnType<typeof parseDev>,
  ) {
    node.title = doc.symbolName || doc.type || path;
    node.devType = doc.type;
    for (const issue of doc.sourceDiagnostics ?? [])
      this.warn(path + " · " + issue.kind);
    if (doc.baseFamily) {
      const family = this.resolve(doc.baseFamily, path);
      if (family) node.families.push(family);
    }
    for (const solid of doc.solidModels) {
      const leaf = this.resolve(solid.solidModelPath, path);
      if (leaf) node.paths.push(leaf);
    }
  }
}

export async function buildEquipment(
  input: MobileModelInput,
): Promise<MobileModel> {
  const root = input.rootEntry;
  if (!root) throw Error("独立设备缺少可解析的根入口");
  const key = [
    input.sourceSha256,
    root,
    "equipment-assembly-source-v1-auto-matrix",
  ].join("|");
  const source = await cachedDomain(
    input,
    "equipment-source",
    key,
    (v): v is Assembly => {
      const s = v as Assembly | undefined;
      return (
        s?.root === root &&
        s.nodes instanceof Map &&
        s.nodes.has(root) &&
        Array.isArray(s.diagnostics)
      );
    },
    () => new EquipmentAssembly(input, root).build(),
    (s) => !s.retry,
  );
  const families = new Map<string, ReturnType<typeof parseFamDocument>>();
  const summary = {
    kind: input.kind,
    counts: {
      entries: input.entries.length,
      occurrences: source.nodes.size,
      devDocuments: source.devDocuments,
    },
    partial: source.issues > 0,
    diagnostics: source.diagnostics,
  };
  const model = queryTrees(summary, { assembly: source }, async (_, row) => {
    const node = source.nodes.get(row.key)!;
    const result = assemblyDetail(source, node);
    await addFamilies(input, node, result, families);
    return result;
  });
  return { ...model, scene: () => equipmentScenePlan(source) };
}

function equipmentScenePlan(source: Assembly): MobileScenePlan {
  const root = source.nodes.get(source.root)!;
  const plan: MobileScenePlan = {
    kind: "equipment",
    matrixLayout: source.matrixLayout,
    roots: [],
    ifcPaths: [],
    bindings: [],
    sourceRows: new Map(),
    ownerRows: new Map(),
    diagnostics: source.diagnostics,
    membership: { entities: [], pending: [], memberships: [] },
  };
  if (root.documentPath)
    plan.roots.push({
      id: root.key,
      sourceId: root.key,
      sourceContextId: root.key,
      devPath: root.documentPath,
      name: root.title,
      placementMatrix: source.rootMatrix ?? [...identityPlacement],
    });
  for (const node of source.nodes.values()) {
    plan.sourceRows.set(node.key, {
      view: "assembly",
      key: node.key,
      title: node.title,
      sourceId: node.key,
    });
    if (node.documentPath)
      plan.bindings.push({
        kind: "dev",
        rootOccurrence: root.key,
        sourceId: node.key,
        assemblyPath: node.key.slice(root.key.length + 1),
        devPath: node.documentPath,
      });
  }
  return plan;
}

function assemblyDetail(source: Assembly, node: EquipmentNode): Detail {
  const result: Detail = {
    title: node.title,
    fields: [],
    links: [],
    sources: Array.from(new Set([...node.paths, ...node.families])),
  };
  if (node.devType)
    result.fields.push({
      label: "TYPE",
      value: node.devType,
      path: node.documentPath,
    });
  if (node.slot !== undefined)
    result.fields.push({
      label: "装配引用",
      value: "SUBDEVICE" + node.slot,
      path: node.parent && source.nodes.get(node.parent)?.documentPath,
    });
  if (node.parent)
    result.links.push({
      title: source.nodes.get(node.parent)!.title,
      key: node.parent,
      view: "assembly",
    });
  for (const child of node.children)
    result.links.push({
      title: source.nodes.get(child)!.title,
      key: child,
      view: "assembly",
    });
  return result;
}

async function addFamilies(
  input: MobileModelInput,
  node: EquipmentNode,
  result: Detail,
  familyCache: Map<string, ReturnType<typeof parseFamDocument>>,
) {
  for (const path of node.families) {
    checkModelSignal(input.signal);
    let fam = familyCache.get(path);
    try {
      if (!fam) {
        fam = parseFamDocument(await input.readText(path), path);
        checkModelSignal(input.signal);
        if (familyCache.size >= 64)
          familyCache.delete(familyCache.keys().next().value!);
        familyCache.set(path, fam);
      }
      for (const issue of fam.diagnostics)
        result.fields.push({ label: "FAM 诊断", value: issue.message, path });
      for (const p of fam.value?.properties ?? [])
        result.fields.push({
          label:
            [p.label, p.rawKey].find((k) => /[\u3400-\u9fff]/u.test(k)) ??
            p.label,
          value: p.rawValue,
          path,
          line: p.sourceLine,
        });
    } catch (error) {
      checkModelSignal(input.signal);
      result.fields.push({
        label: "来源读取失败",
        value: String(error),
        path,
      });
    }
  }
}

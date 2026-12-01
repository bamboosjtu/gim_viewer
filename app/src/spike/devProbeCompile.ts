import { parseCbmText, parseDev, parsePhm } from "@gim/gim-sdk/parser";
import {
  compileGeometrySource, composePlacement, identityPlacement, isUsableAffineMatrix,
  placeGeometrySource, type CompiledGeometrySource,
} from "@gim/gim-sdk/geometry";
import { openProbeInput, readProbeText } from "./devProbeInput";
import { readProbeXmlMod } from "./devProbeXml";
import type { DevProbeData } from "./devProbeTypes";

interface Edge {
  reference: string;
  matrix: readonly number[];
  slot: string;
  color?: number;
}

function rgb(r: number, g: number, b: number) {
  return [r, g, b].every(x => Number.isInteger(x) && x >= 0 && x <= 255)
    ? r * 65536 + g * 256 + b : undefined;
}

class DevAssembly {
  readonly result: DevProbeData;
  private readonly leaves = new Map<string, CompiledGeometrySource>();
  private readonly documents = new Map<string, Edge[]>();
  private readonly active = new Set<string>();
  private readonly templateIds = new Map<object, number>();

  constructor(private readonly input: ReturnType<typeof openProbeInput>) {
    this.result = { rootCbm: input.rootCbm, sourceSha256: input.sourceSha256, parts: [], diagnostics: [],
      counts: { placements: 0, leaves: 0, compiledLeaves: 0, empty: 0, unavailable: 0 } };
  }

  start() {
    const root = this.input.rootCbm;
    const cbm = parseCbmText(readProbeText(this.input.files.get(root)!), root);
    const values = cbm.properties.TRANSFORMMATRIX?.split(",").map(value => value.trim() ? Number(value) : NaN);
    const matrix = values && isUsableAffineMatrix(values) ? values : identityPlacement;
    if (values && matrix === identityPlacement) this.result.diagnostics.push(root + " 无效根变换，位置待确认");
    const dev = this.input.resolve(cbm.objectModelPointer, root);
    if (!dev || !/\.dev$/i.test(dev)) throw new Error("CBM 的 DEV 入口缺失或有歧义");
    this.visit(dev, dev, matrix);
    return this.result;
  }

  private edges(path: string): Edge[] {
    const cached = this.documents.get(path);
    if (cached) return cached;
    const text = readProbeText(this.input.files.get(path)!);
    const isDev = /\.dev$/i.test(path);
    const doc = isDev ? parseDev(text, path) : parsePhm(text, path);
    for (const issue of doc.sourceDiagnostics ?? []) this.result.diagnostics.push(path + " " + issue.kind);
    const edges: Edge[] = doc.solidModels.map((solid, i) => {
      const color = "color" in solid ? solid.color : undefined;
      return { reference: solid.solidModelPath, matrix: solid.transformMatrix, slot: "solid:" + i,
        color: color ? rgb(color.r, color.g, color.b) : undefined };
    });
    if ("subDevices" in doc) for (const sub of doc.subDevices)
      edges.push({ reference: sub.devPath, matrix: sub.transformMatrix, slot: "sub:" + sub.sourceIndex });
    this.documents.set(path, edges);
    return edges;
  }

  private visit(path: string, address: string, matrix: readonly number[], color?: number) {
    const counts = this.result.counts;
    if (++counts.placements > 16384) throw new Error("DEV 探针超过装配工作量上限");
    if (this.active.has(path) || this.active.size >= 256) {
      this.missing(address, "装配循环或超过深度限制");
      return;
    }
    if (!/\.(dev|phm)$/i.test(path)) {
      this.placeLeaf(path, address, matrix, color);
      return;
    }
    this.active.add(path);
    try {
      let edges: Edge[];
      try { edges = this.edges(path); }
      catch (error) { this.missing(path, String(error)); return; }
      for (const edge of edges) {
        const target = this.input.resolve(edge.reference, path);
        const branch = address + "/" + edge.slot;
        if (!target) this.missing(branch, "缺失或多义引用 " + edge.reference);
        else this.visit(target, branch, composePlacement(matrix, edge.matrix), edge.color ?? color);
      }
    } finally {
      this.active.delete(path);
    }
  }

  private compiled(path: string) {
    const cached = this.leaves.get(path);
    if (cached) return cached;
    const bytes = this.input.files.get(path)!;
    const sourceVersion = this.input.sourceSha256;
    const source = /\.stl$/i.test(path)
      ? compileGeometrySource({ format: "stl", sourceVersion, sourcePath: path, bytes }, { lod: 1 })
      : compileGeometrySource({ format: "xml-mod", sourceVersion,
          document: readProbeXmlMod(readProbeText(bytes), path) }, { lod: 1 });
    this.leaves.set(path, source);
    this.result.counts.compiledLeaves++;
    return source;
  }

  private missing(source: string, reason: string) {
    this.result.counts.unavailable++;
    this.result.diagnostics.push(source + " " + reason);
  }

  private placeLeaf(path: string, assemblyPath: string, matrix: readonly number[], color?: number) {
    this.result.counts.leaves++;
    if (!/\.(stl|mod)$/i.test(path)) return this.missing(path, "不支持的几何来源");
    let source: CompiledGeometrySource;
    try { source = this.compiled(path); }
    catch (error) { this.missing(path, String(error)); return; }
    const placed = placeGeometrySource(source, [{ rootOccurrence: this.input.rootCbm,
      assemblyPath, referencePath: path, localToParent: matrix }]);
    for (const obj of placed.objects) {
      if (!obj.visible) continue;
      if (obj.availability === "empty") this.result.counts.empty++;
      if (!obj.parts.length && obj.availability !== "empty")
        this.missing(path + "#" + (obj.address.entityId ?? "?"), obj.diagnostics[0]?.code ?? "unavailable");
      for (const part of obj.parts) {
        const template = placed.templates.get(part.templateKey);
        if (template?.kind !== "mesh") continue;
        const tint = part.sourceColor;
        const templateId = this.templateIds.get(template) ?? this.templateIds.size;
        this.templateIds.set(template, templateId);
        this.result.parts.push({ templateId, address: part.address, positions: template.mesh.positions, normals: template.mesh.normals,
          indices: template.mesh.indices, matrix: part.localToParent, sourceId: part.instanceId,
          color: color ?? (tint ? rgb(Number(tint.R), Number(tint.G), Number(tint.B)) : undefined) });
      }
    }
  }
}

export function compileDevProbe(input: ArrayBuffer): DevProbeData {
  return new DevAssembly(openProbeInput(input)).start();
}

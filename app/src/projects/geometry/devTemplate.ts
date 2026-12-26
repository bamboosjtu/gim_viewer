import {
  composePlacement,
  identityPlacement,
  placeGeometrySource,
  placeGeometryRange,
  type MeshData,
  type SyncBooleanBackend,
  type GeometryLod,
} from "@gim/gim-sdk/geometry";
import { createEntryIndex } from "@gim/gim-sdk/source";
import { heapHeadroom, ModelMemoryError } from "../modelMemory";
import type { StationPaint } from "@gim/gim-primitives/geometry/stationPalette.js";
import type { DevCompiledSource } from "./devBoolean";
import type { SourceEntry } from "../../native/projectSource";
import {
  compileDevSource,
  geometryColor,
  modOpacity,
  readAssemblyEdges,
  type DevEdge,
} from "./devSource";
import limits from "../../../../contracts/gim-limits.json";

export interface DevPart {
  standardPaint?: StationPaint;
  opacity?: number;
  meshKey: string;
  assemblyPath: string;
  matrix: readonly number[];
  color?: number;
  approximated?: boolean;
}

export interface DevTemplate {
  omittedSmall?: number;
  memoryDeferred?: boolean;
  path: string;
  lod: GeometryLod;
  parts: DevPart[];
  meshes: Map<string, MeshData>;
  diagnostics: string[];
  missing: number;
  bytes: number;
  retryable: boolean;
  visited: number;
}

interface DevReads {
  read(path: string): Promise<string>;
  readBinary(path: string): Promise<Uint8Array>;
  prefetch(paths: readonly string[]): void;
}
const mib = 1024 * 1024;
const siblingBatchSize = 32;
const isAssembly = (path: string) => /\.(dev|phm)$/i.test(path);
type Reference = { edge: DevEdge; target: string | undefined };
type Appearance = Pick<DevPart, "color" | "opacity" | "standardPaint">;
function leafAppearance(
  part: ReturnType<
    typeof placeGeometrySource
  >["objects"][number]["parts"][number],
  source: DevCompiledSource,
  style: Appearance,
): Appearance {
  const tint = part.sourceColor;
  const intrinsic =
    part.address.entityId === undefined
      ? undefined
      : source.paints?.get(part.address.entityId);
  return {
    color:
      style.color ??
      (tint && geometryColor(Number(tint.R), Number(tint.G), Number(tint.B))),
    opacity:
      style.opacity ?? modOpacity(Number(tint?.A), source.colorMaxA ?? 0),
    standardPaint:
      intrinsic === null ? undefined : (intrinsic ?? style.standardPaint),
  };
}
type Assembly = {
  paint?: StationPaint;
  references: Reference[];
  diagnostics: ReturnType<typeof readAssemblyEdges>["diagnostics"];
};
type BuildState = {
  result: DevTemplate;
  headroom: () => number;
  parents: Set<string>;
  fallback?: { part: DevPart; mesh: MeshData; extent: number };
};

function meshBytes(mesh: MeshData) {
  return (
    mesh.positions.byteLength +
    mesh.normals.byteLength +
    (mesh.indices?.byteLength ?? 0) +
    (mesh.uvs?.byteLength ?? 0)
  );
}

function meshViews(mesh: MeshData) {
  return [mesh.positions, mesh.normals, mesh.indices, mesh.uvs];
}

/** Transfer only exclusive stores. The Worker keeps borrowed leaf buffers. */
export function devTemplateTransfers(
  template: DevTemplate,
  retained?: WeakSet<ArrayBuffer>,
) {
  const transfers = new Set<ArrayBuffer>();
  for (const mesh of template.meshes.values())
    for (const view of meshViews(mesh)) {
      const buffer = view?.buffer;
      if (buffer instanceof ArrayBuffer && !retained?.has(buffer))
        transfers.add(buffer);
    }
  return [...transfers];
}

export class DevTemplateCompiler {
  readonly retainedLeafBuffers = new WeakSet<ArrayBuffer>();
  private readonly index;
  private documents = new Map<string, Assembly>();
  private readonly smallAssemblies = new Set<string>();
  private leaves = new Map<
    string,
    { source: DevCompiledSource; bytes: number }
  >();
  private leafBytes = 0;
  constructor(
    entries: readonly SourceEntry[],
    private reads: DevReads,
    private sha: string,
    private createBackend?: () => SyncBooleanBackend,
    private matrixLayout?: import("@gim/gim-sdk/parser").MatrixLayout,
  ) {
    this.index = createEntryIndex(entries.map((e) => e.path));
    for (const entry of entries)
      if (entry.bytes <= limits.smallTextBytes && isAssembly(entry.path))
        this.smallAssemblies.add(entry.path);
  }
  trimCaches() {
    this.documents.clear();
    this.leaves.clear();
    this.leafBytes = 0;
  }
  async build(path: string, lod: GeometryLod, availableMemory?: number | null) {
    const { steps } = this.start(path, lod, () => availableMemory ?? Infinity);
    let next = await steps.next();
    while (!next.done) next = await steps.next();
    return next.value;
  }
  start(path: string, lod: GeometryLod, available: () => number) {
    const heap = heapHeadroom() ?? Infinity;
    const result: DevTemplate = {
      path,
      lod,
      parts: [],
      meshes: new Map(),
      diagnostics: [],
      missing: 0,
      bytes: 0,
      retryable: false,
      visited: 0,
    };
    const state: BuildState = {
      result,
      headroom: () => Math.min(heap, available()),
      parents: new Set(),
    };
    return {
      steps: this.assemble(state),
      retainedBytes: () =>
        result.bytes +
        (result.parts.length + state.parents.size) * 96 +
        (state.fallback ? meshBytes(state.fallback.mesh) : 0),
    };
  }
  private async *assemble(
    state: BuildState,
  ): AsyncGenerator<void, DevTemplate, void> {
    const { result } = state;
    yield* this.visit(result.path, "", identityPlacement, state);
    const { fallback } = state;
    if (!result.parts.length && fallback) {
      this.appendPart(state, fallback.part, fallback.mesh);
      result.omittedSmall = (result.omittedSmall ?? 1) - 1;
    }
    state.fallback = undefined;
    return result;
  }
  private appendPart(state: BuildState, part: DevPart, mesh: MeshData) {
    const { result } = state;
    if (!result.meshes.has(part.meshKey)) {
      const bytes = result.bytes + meshBytes(mesh);
      if (bytes > state.headroom()) {
        this.deferMemory(result, result.path);
        return;
      }
      result.bytes = bytes;
      result.meshes.set(part.meshKey, mesh);
    }
    result.parts.push(part);
  }
  private fail(
    result: DevTemplate,
    path: string,
    error: string,
    retryable = false,
  ) {
    result.missing++;
    result.retryable ||= retryable;
    if (result.diagnostics.length < 40)
      result.diagnostics.push(path + " · " + error);
  }
  private async document(path: string) {
    const existing = this.documents.get(path);
    if (existing) return existing;
    const { edges, diagnostics, paint } = readAssemblyEdges(
      await this.reads.read(path),
      path,
      this.matrixLayout,
    );
    const parsed = {
      paint,
      references: edges.map((edge) => ({
        edge,
        target: this.index.resolve(edge.reference, path) ?? undefined,
      })),
      diagnostics,
    };
    if (this.documents.size >= 4096)
      this.documents.delete(this.documents.keys().next().value!);
    this.documents.set(path, parsed);
    return parsed;
  }
  private prefetchReferences(refs: Reference[]) {
    const targets = new Set<string>();
    for (const { target } of refs)
      if (target && /\.(dev|phm|mod)$/i.test(target)) targets.add(target);
    const paths = [...targets];
    this.reads.prefetch(paths);
    return paths;
  }
  private async *prepareSiblings(
    paths: string[],
  ): AsyncGenerator<void, string[], void> {
    const small = paths.filter((path) => this.smallAssemblies.has(path));
    const children = new Set<string>();
    for (let start = 0; start < small.length; start += siblingBatchSize) {
      const batch = small.slice(start, start + siblingBatchSize);
      const rows = await Promise.all(
        batch.map((path) => this.document(path).catch(() => undefined)),
      );
      for (const path of this.prefetchReferences(
        rows.flatMap((row) => row?.references ?? []),
      ))
        children.add(path);
      yield;
    }
    return [...children];
  }
  private deferMemory(result: DevTemplate, path: string) {
    if (!result.memoryDeferred)
      result.diagnostics.push(path + " · 装配所需内存超过当前可用内存");
    result.memoryDeferred = true;
    result.retryable = true;
  }
  private async *visit(
    path: string,
    assemblyPath: string,
    matrix: readonly number[],
    state: BuildState,
    style: Appearance = {},
  ): AsyncGenerator<void, void, void> {
    const { parents, result } = state;
    result.visited++;
    if (parents.has(path)) {
      this.fail(result, path, "装配引用成环");
      return;
    }
    if (
      result.bytes + (parents.size + result.parts.length) * 96 >
      state.headroom()
    ) {
      this.deferMemory(result, path);
      return;
    }
    try {
      if (!isAssembly(path)) {
        await this.placeLeaf(path, assemblyPath, matrix, state, style);
        return;
      }
      parents.add(path);
      const doc = await this.document(path);
      const { references, diagnostics } = doc;
      for (const issue of diagnostics) this.fail(result, path, issue.kind);
      yield* this.visitChildren(
        path,
        references,
        assemblyPath,
        matrix,
        state,
        /\.dev$/i.test(path) ? { ...style, standardPaint: doc.paint } : style,
      );
    } catch (e) {
      if (e instanceof Error && e.name === "AbortError") throw e;
      if (e instanceof ModelMemoryError) this.deferMemory(result, path);
      else this.fail(result, path, String(e), true);
    } finally {
      parents.delete(path);
    }
  }
  private async *visitChildren(
    path: string,
    references: Reference[],
    assemblyPath: string,
    matrix: readonly number[],
    state: BuildState,
    style: Appearance,
  ): AsyncGenerator<void, void, void> {
    const { result } = state;
    for (let start = 0; start < references.length; start += siblingBatchSize) {
      const batch = references.slice(start, start + siblingBatchSize);
      const paths = this.prefetchReferences(batch);
      // Gather across siblings before descending through DEV → PHM → MOD.
      // Placement still walks every edge in the original order.
      if (paths.length > 1) {
        const children = yield* this.prepareSiblings(paths);
        yield* this.prepareSiblings(
          children.filter((child) => /\.phm$/i.test(child)),
        );
      }
      for (const { edge, target } of batch) {
        if (result.bytes + result.parts.length * 96 > state.headroom()) {
          this.deferMemory(result, path);
          return;
        }
        const child = assemblyPath ? assemblyPath + "/" + edge.slot : edge.slot;
        // Pause at a real edge, including when traversing a deep chain of declarations.
        yield;
        if (!target)
          this.fail(result, path, "缺失或歧义引用 " + edge.reference);
        else
          yield* this.visit(
            target,
            child,
            composePlacement(matrix, edge.matrix),
            state,
            edge.color === undefined
              ? style
              : { ...style, color: edge.color, opacity: edge.opacity },
          );
      }
    }
  }
  private async compileLeaf(path: string, lod: GeometryLod) {
    const key = path + "\0" + lod;
    const existing = this.leaves.get(key);
    if (existing) return existing.source;
    const input = /\.stl$/i.test(path)
      ? await this.reads.readBinary(path)
      : await this.reads.read(path);
    const source = compileDevSource(
      path,
      this.sha,
      input,
      lod,
      this.createBackend,
      this.matrixLayout,
    );
    let bytes = 0;
    for (const row of source.templates.values())
      if (row.kind === "mesh") bytes += meshBytes(row.mesh);
    if (bytes <= 32 * mib) {
      while (
        this.leaves.size &&
        (this.leafBytes + bytes > 32 * mib || this.leaves.size >= 1536)
      ) {
        const first = this.leaves.keys().next().value!;
        this.leafBytes -= this.leaves.get(first)!.bytes;
        this.leaves.delete(first);
      }
      this.leafBytes += bytes;
      for (const row of source.templates.values())
        if (row.kind === "mesh")
          for (const view of meshViews(row.mesh)) {
            const buffer = view?.buffer;
            if (buffer instanceof ArrayBuffer)
              this.retainedLeafBuffers.add(buffer);
          }
      this.leaves.set(key, { source, bytes });
    }
    return source;
  }
  private async placeLeaf(
    path: string,
    assemblyPath: string,
    matrix: readonly number[],
    state: BuildState,
    style: Appearance,
  ) {
    const { result } = state;
    if (!/\.(mod|stl)$/i.test(path)) {
      this.fail(result, path, "当前几何类型不可绘制");
      return;
    }
    const source = await this.compileLeaf(path, result.lod);
    const batch = placeGeometrySource(source, [
      {
        rootOccurrence: result.path,
        assemblyPath,
        referencePath: path,
        localToParent: matrix,
      },
    ]);
    for (const object of batch.objects) {
      if (!object.visible) continue;
      if (
        object.availability !== "available" &&
        object.availability !== "empty"
      ) {
        const code = object.diagnostics[0]?.code ?? object.availability;
        this.fail(result, path, code);
      }
      for (const part of object.parts) {
        const template = batch.templates.get(part.templateKey);
        if (template?.kind !== "mesh") continue;
        const meshKey = path + "\0" + result.lod + "\0" + part.templateKey;
        const devicePart: DevPart = {
          ...leafAppearance(part, source, style),
          meshKey,
          assemblyPath,
          matrix: part.localToParent,
          approximated:
            part.quality === "preview-only" || part.quality === "estimated",
        };
        const cutoff =
          result.lod < 2 ? source.thresholds?.get(part.templateKey) : undefined;
        if (cutoff) {
          const range = placeGeometryRange(
            object.range,
            part.localToParent,
            "display",
          );
          if (range.coverage === "conservative") {
            const { min, max } = range.bounds,
              extent = Math.max(
                max[0] - min[0],
                max[1] - min[1],
                max[2] - min[2],
              );
            if (extent <= cutoff) {
              result.omittedSmall = (result.omittedSmall ?? 0) + 1;
              if (extent > (state.fallback?.extent ?? -Infinity))
                state.fallback = {
                  extent,
                  mesh: template.mesh,
                  part: devicePart,
                };
              continue;
            }
          }
        }
        this.appendPart(state, devicePart, template.mesh);
      }
    }
  }
}

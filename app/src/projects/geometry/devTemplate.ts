import {
  composePlacement,
  identityPlacement,
  placeGeometrySource,
  type CompiledGeometrySource,
  type MeshData,
  type GeometryLod,
} from "@gim/gim-sdk/geometry";
import { createEntryIndex } from "@gim/gim-sdk/source";
import { heapHeadroom, ModelMemoryError } from "../modelMemory";
import type { SourceEntry } from "../../native/projectSource";
import {
  compileDevSource,
  geometryColor,
  readAssemblyEdges,
} from "./devSource";

export interface DevPart {
  meshKey: string;
  assemblyPath: string;
  matrix: readonly number[];
  color?: number;
  approximated?: boolean;
}

export interface DevTemplate {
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

function meshBytes(mesh: MeshData) {
  return (
    mesh.positions.byteLength +
    mesh.normals.byteLength +
    (mesh.indices?.byteLength ?? 0) +
    (mesh.uvs?.byteLength ?? 0)
  );
}

export class DevTemplateCompiler {
  private memory?: number | null;
  private readonly index;
  private documents = new Map<string, ReturnType<typeof readAssemblyEdges>>();
  private leaves = new Map<
    string,
    { source: CompiledGeometrySource; bytes: number }
  >();
  private leafBytes = 0;
  constructor(
    entries: readonly SourceEntry[],
    private reads: DevReads,
    private sha: string,
  ) {
    this.index = createEntryIndex(entries.map((e) => e.path));
  }
  async build(path: string, lod: GeometryLod, availableMemory?: number | null) {
    this.memory = Math.min(
      availableMemory ?? Infinity,
      heapHeadroom() ?? Infinity,
    );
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
    await this.visit(path, "", identityPlacement, new Set(), result);
    return result;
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
    const parsed = readAssemblyEdges(await this.reads.read(path), path);
    if (this.documents.size >= 4096)
      this.documents.delete(this.documents.keys().next().value!);
    this.documents.set(path, parsed);
    return parsed;
  }
  private deferMemory(result: DevTemplate, path: string) {
    if (!result.memoryDeferred)
      result.diagnostics.push(path + " · 装配所需内存超过当前可用内存");
    result.memoryDeferred = true;
    result.retryable = true;
  }
  private async visit(
    path: string,
    assemblyPath: string,
    matrix: readonly number[],
    parents: Set<string>,
    result: DevTemplate,
    color?: number,
  ) {
    result.visited++;
    if (parents.has(path)) {
      this.fail(result, path, "装配引用成环");
      return;
    }
    if (
      this.memory != null &&
      result.bytes + (parents.size + result.parts.length) * 96 > this.memory
    ) {
      this.deferMemory(result, path);
      return;
    }
    if (!/\.(dev|phm)$/i.test(path)) {
      await this.placeLeaf(path, assemblyPath, matrix, result, color);
      return;
    }
    parents.add(path);
    try {
      const { edges, diagnostics } = await this.document(path);
      for (const issue of diagnostics) this.fail(result, path, issue.kind);
      const refs = edges.map((edge) => ({
        edge,
        target: this.index.resolve(edge.reference, path),
      }));
      this.reads.prefetch(
        refs.flatMap(({ target }) =>
          target && /\.(dev|phm|mod)$/i.test(target) ? [target] : [],
        ),
      );
      for (const { edge, target } of refs) {
        if (
          this.memory != null &&
          result.bytes + result.parts.length * 96 > this.memory
        ) {
          this.deferMemory(result, path);
          break;
        }
        const child = assemblyPath ? assemblyPath + "/" + edge.slot : edge.slot;
        if (!target)
          this.fail(result, path, "缺失或歧义引用 " + edge.reference);
        else
          await this.visit(
            target,
            child,
            composePlacement(matrix, edge.matrix),
            parents,
            result,
            edge.color ?? color,
          );
      }
    } catch (e) {
      if (e instanceof ModelMemoryError) this.deferMemory(result, path);
      else this.fail(result, path, String(e), true);
    } finally {
      parents.delete(path);
    }
  }
  private async compileLeaf(path: string, lod: GeometryLod) {
    const key = path + "\0" + lod;
    const existing = this.leaves.get(key);
    if (existing) return existing.source;
    const input = /\.stl$/i.test(path)
      ? await this.reads.readBinary(path)
      : await this.reads.read(path);
    const source = compileDevSource(path, this.sha, input, lod);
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
      this.leaves.set(key, { source, bytes });
    }
    return source;
  }
  private async placeLeaf(
    path: string,
    assemblyPath: string,
    matrix: readonly number[],
    result: DevTemplate,
    color?: number,
  ) {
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
        if (!result.meshes.has(meshKey)) {
          const nextBytes = result.bytes + meshBytes(template.mesh);
          if (this.memory != null && nextBytes > this.memory) {
            this.deferMemory(result, path);
            return;
          }
          result.bytes = nextBytes;
          result.meshes.set(meshKey, template.mesh);
        }
        const tint = part.sourceColor;
        result.parts.push({
          meshKey,
          assemblyPath,
          matrix: part.localToParent,
          color:
            color ??
            (tint
              ? geometryColor(Number(tint.R), Number(tint.G), Number(tint.B))
              : undefined),
          approximated:
            part.quality === "preview-only" || part.quality === "estimated",
        });
      }
    }
  }
}

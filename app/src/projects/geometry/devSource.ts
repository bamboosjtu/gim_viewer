import { parseDev, parsePhm } from "@gim/gim-sdk/parser";
import {
  compileGeometrySource,
  type GeometryLod,
  type SyncBooleanBackend,
} from "@gim/gim-sdk/geometry";
import { readXmlMod } from "./xmlMod";
import { composeDevMod, type DevCompiledSource } from "./devBoolean";

export interface DevEdge {
  reference: string;
  matrix: readonly number[];
  slot: string;
  color?: number;
}

export function geometryColor(r: number, g: number, b: number) {
  return [r, g, b].every((x) => Number.isInteger(x) && x >= 0 && x <= 255)
    ? r * 65536 + g * 256 + b
    : undefined;
}

export function readAssemblyEdges(text: string, path: string) {
  const doc = /\.dev$/i.test(path)
    ? parseDev(text, path)
    : parsePhm(text, path);
  const edges: DevEdge[] = doc.solidModels.map((solid, i) => {
    const color = "color" in solid ? solid.color : undefined;
    return {
      reference: solid.solidModelPath,
      matrix: solid.transformMatrix,
      slot: "solid:" + i,
      color: color ? geometryColor(color.r, color.g, color.b) : undefined,
    };
  });
  if ("subDevices" in doc)
    for (const sub of doc.subDevices) {
      edges.push({
        reference: sub.devPath,
        matrix: sub.transformMatrix,
        slot: "sub:" + sub.sourceIndex,
      });
    }
  return { edges, diagnostics: doc.sourceDiagnostics ?? [] };
}

export function compileDevSource(
  path: string,
  sourceVersion: string,
  input: string | Uint8Array,
  lod: GeometryLod,
  createBackend?: () => SyncBooleanBackend,
): DevCompiledSource {
  if (typeof input === "string") {
    const document = readXmlMod(input, path);
    return composeDevMod(
      document,
      compileGeometrySource(
        { format: "xml-mod", sourceVersion, document },
        { lod },
      ),
      lod,
      createBackend,
    );
  }
  return compileGeometrySource(
    { format: "stl", sourceVersion, sourcePath: path, bytes: input },
    { lod },
  );
}

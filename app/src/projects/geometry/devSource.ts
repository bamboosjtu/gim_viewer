import { hasImageTexture } from "@gim/gim-primitives/imageTextureReference.js";
import { parseDev, parsePhm } from "@gim/gim-sdk/parser";
import {
  stationPaint,
  stationPartPaint,
  type StationPaint,
} from "@gim/gim-primitives/geometry/stationPalette.js";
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
  opacity?: number;
}

export function modOpacity(a: number, max: number) {
  return Number.isFinite(a) && a > 0
    ? Math.min(1, a / (max > 100 ? 255 : 100))
    : 1;
}

export function geometryColor(r: number, g: number, b: number) {
  return [r, g, b].every((x) => Number.isInteger(x) && x >= 0 && x <= 255)
    ? r * 65536 + g * 256 + b
    : undefined;
}

export function readAssemblyEdges(
  text: string,
  path: string,
  inherited?: import("@gim/gim-sdk/parser").MatrixLayout,
) {
  const doc = /\.dev$/i.test(path)
    ? parseDev(text, path, { inherited })
    : parsePhm(text, path, { inherited });
  const edges: DevEdge[] = doc.solidModels.map((solid, i) => {
    const color = "color" in solid ? solid.color : undefined;
    return {
      reference: solid.solidModelPath,
      matrix: solid.transformMatrix,
      slot: "solid:" + i,
      color: color ? geometryColor(color.r, color.g, color.b) : undefined,
      opacity: color
        ? modOpacity(
            color.a,
            "colorMaxA" in doc ? (doc.colorMaxA ?? color.a) : color.a,
          )
        : undefined,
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
  return {
    edges,
    paint:
      "symbolName" in doc
        ? stationPaint([doc.symbolName, doc.type])
        : undefined,
    diagnostics: doc.sourceDiagnostics ?? [],
  };
}

export function compileDevSource(
  path: string,
  sourceVersion: string,
  input: string | Uint8Array,
  lod: GeometryLod,
  createBackend?: () => SyncBooleanBackend,
  inherited?: import("@gim/gim-sdk/parser").MatrixLayout,
): DevCompiledSource {
  if (typeof input === "string") {
    const document = readXmlMod(input, path, inherited);
    const compiled = composeDevMod(
      document,
      compileGeometrySource(
        { format: "xml-mod", sourceVersion, document },
        { lod },
      ),
      lod,
      createBackend,
    );
    const paints = new Map<number, StationPaint | null>();
    for (const entity of document.entities) {
      if (entity.id === undefined) continue;
      if (hasImageTexture(entity.raw)) paints.set(entity.id, null);
      else {
        const paint = stationPartPaint(
          entity.raw.attrs,
          entity.primitive?.sourceTag ?? "",
        );
        if (paint !== undefined) paints.set(entity.id, paint);
      }
    }
    const colorMaxA = document.entities.reduce(
      (max, e) => Math.max(max, Number(e.color?.A) || 0),
      0,
    );
    return { ...compiled, paints, colorMaxA };
  }
  return compileGeometrySource(
    { format: "stl", sourceVersion, sourcePath: path, bytes: input },
    { lod },
  );
}

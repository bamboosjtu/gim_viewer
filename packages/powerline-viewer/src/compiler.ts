import { compileFooting } from "./foundations.js";
import { parsePowerlineModResult } from "@gim/gim-sdk/parser";
import {
  compileTowerSkeleton,
  compileSelectedLineAssembly,
  compileGeometrySource,
  type CompiledGeometrySource,
} from "@gim/gim-sdk/geometry";
import { resolveTowerTopology, selectTowerParts } from "@gim/powerline-core";
import { lowerTemplate } from "./placement.js";
export type Job = {
  path: string;
  slot: string;
  role?: string;
  detail: boolean;
  modLeg?: string;
  height?: number;
  data: string | Uint8Array;
};
export function compile(c: Job): CompiledGeometrySource {
  const { path, data } = c;
  if (typeof data !== "string")
    return compileGeometrySource(
      {
        format: "stl",
        bytes: data,
        sourcePath: path,
        sourceVersion: "session",
      },
      { limits: { maxVertices: 1500000 } },
    );
  const result = parsePowerlineModResult(
    data,
    path,
    /^STRING/i.test(c.slot) ? "STRING" : (c.role ?? ""),
  );
  const v = result.value?.records;
  if (!v) throw Error(result.status);
  if ("hNum" in v) return tower(c, v);
  if ("connectionPoints" in v) {
    const pts = v.connectionPoints;
    return compileTowerSkeleton(path, "session", [
      {
        sectionIndex: 0,
        points: pts,
        ports: pts.map((a) => ({ ...a, name: String(a.id) })),
        rods: [],
      },
    ]);
  }
  if ("signature" in v && "type" in v) return compileFooting(path, v);
  if ("pointNum" in v && v.space === "local") {
    const points = new Map(v.localPoints.map((p) => [p.id, p]));
    return compileTowerSkeleton(path, "session", [
      {
        sectionIndex: 0,
        points: v.localPoints,
        ports: [],
        rods: v.edges.map((e, ordinal) => ({
          ordinal,
          start: points.get(e.fromId),
          end: points.get(e.toId),
        })),
      },
    ]);
  }
  if ("bolts" in v) return bolts(path, v);
  throw Error("未支持的线路图元");
}

function tower(c: Job, v: Parameters<typeof selectTowerParts>[0]) {
  const { path, detail } = c;
  if (c.height != null) {
    const heightMm = c.height * 1000;
    const choice = v.hRecords.find((h) => h.height === heightMm);
    const offsets = c.modLeg
      ?.split(/[,，]/)
      .map((v) => (v.trim() ? Number(v) * 1000 : NaN));
    const selection = selectTowerParts(v, {
      heightMm,
      reductionsMm: offsets,
    });
    if (choice) {
      const offset = selection.memberScopesResolved
        ? heightMm -
          v.hRecords.reduce((m, h) => Math.max(h.height, m), heightMm)
        : 0;
      const source = detail
        ? compileSelectedLineAssembly(path, "session", selection, 0)
        : compileTowerSkeleton(path, "session", selection.sections);
      return lowerTemplate(source, offset);
    }
  }
  return compileTowerSkeleton(path, "session", resolveTowerTopology(v));
}

function bolts(
  path: string,
  v: ReturnType<typeof import("@gim/gim-sdk/parser").parseSectionKvRecord>,
) {
  const solids = v.bolts
    .slice(0, 2048)
    .flatMap(({ spec, index, length, position, projectionMm, anchorMm }) => {
      const diameter = Number(/^M([\d.]+)$/i.exec(spec)?.[1]);
      if (!(diameter > 0 && (anchorMm ?? length) > 0)) return [];
      const { x, y, z } = position;
      return [
        {
          key: "bolt/" + index,
          quality: "preview-only" as const,
          shape: {
            kind: "Cylinder" as const,
            height: (anchorMm ?? length) + (projectionMm ?? 0),
            radius: diameter / 2,
          },
          placement: [
            1,
            0,
            0,
            0,
            0,
            1,
            0,
            0,
            0,
            0,
            1,
            0,
            x,
            y,
            z - (anchorMm ?? length),
            1,
          ],
        },
      ];
    });
  return compileSelectedLineAssembly(
    path,
    "session",
    {
      sections: [],
      confirmed: false,
      selectionKey: "bolt",
      solids,
      missing: solids.length === v.boltNum ? [] : ["bolt-count"],
    },
    0,
  );
}

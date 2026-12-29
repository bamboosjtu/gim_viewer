import { type RawIfcEntity } from "../../parser/ifcStep.js";
import { meaningfulIfcEnum, parseRef, parseRefs } from "./ifcStepValues.js";
import { type IfcPlacementSummary } from "../ifcSpatialTypes.js";
import { composePlacement } from "../../shared/matrix.js";

function identityMatrix(): number[] {
  return [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
}

interface IfcLengthUnit {
  name?: string;
  scaleToMetres?: number;
}

// A file can define several length units for property values. Only the
// project's unit assignment determines the length of placement coordinates.
export function parseLengthUnit(
  records: ReadonlyMap<number, RawIfcEntity>,
): IfcLengthUnit {
  let fallback: IfcLengthUnit | undefined;
  for (const record of records.values()) {
    if (record.ifcType === "IFCSIUNIT" && !fallback)
      fallback = siLength(record);
    if (record.ifcType !== "IFCPROJECT") continue;
    const ref = parseRef(record.args[8]);
    if (ref === null) continue;
    const assignment = records.get(ref);
    if (assignment?.ifcType !== "IFCUNITASSIGNMENT") continue;
    const lengths = parseRefs(assignment.args[0])
      .map((id) => siLength(records.get(id)))
      .filter(Boolean);
    return lengths.length === 1 ? lengths[0]! : {};
  }
  return fallback ?? {};
}

function siLength(record?: RawIfcEntity): IfcLengthUnit | undefined {
  if (record?.ifcType !== "IFCSIUNIT") return;
  const offset = meaningfulIfcEnum(record.args[0]) === "LENGTHUNIT" ? 0 : 1;
  if (meaningfulIfcEnum(record.args[offset]) !== "LENGTHUNIT") return;
  const prefix = meaningfulIfcEnum(record.args[offset + 1]);
  const name = meaningfulIfcEnum(record.args[offset + 2]);
  const prefixScale: Record<string, number> = {
    EXA: 1e18,
    PETA: 1e15,
    TERA: 1e12,
    GIGA: 1e9,
    MEGA: 1e6,
    KILO: 1e3,
    HECTO: 1e2,
    DECA: 1e1,
    DECI: 1e-1,
    CENTI: 1e-2,
    MILLI: 1e-3,
    MICRO: 1e-6,
    NANO: 1e-9,
    PICO: 1e-12,
  };
  const baseScale = name === "FOOT" ? 0.3048 : name === "INCH" ? 0.0254 : 1;
  return {
    name: [prefix, name].filter(Boolean).join(" ") || undefined,
    scaleToMetres: baseScale * (prefixScale[prefix] ?? 1),
  };
}

type Vec3 = [number, number, number];

export function createIfcPlacementResolver(
  detailById: Map<number, RawIfcEntity>,
  unit: IfcLengthUnit,
): { resolve: (id: number | null) => IfcPlacementSummary | null } {
  const cache = new Map<number, IfcPlacementSummary | null>();
  const resolving = new Set<number>();
  const resolve = (id: number | null): IfcPlacementSummary | null => {
    if (id == null) return null;
    const cached = cache.get(id);
    if (cached !== undefined) return cached;
    if (resolving.has(id)) return null;
    const record = detailById.get(id);
    if (!record) {
      cache.set(id, null);
      return null;
    }
    resolving.add(id);
    let result: IfcPlacementSummary | null = null;
    if (record.ifcType === "IFCLOCALPLACEMENT") {
      // IFC 标准字段顺序为 PlacementRelTo, RelativePlacement。
      // RelativePlacement 可以为 `$`（表示单位局部变换）；少数导出器
      // 会把 PlacementRelTo 直接写成 AXIS2PLACEMENT，下面的 fallback 兼容它。
      const parentRef = parseRef(record.args[0]);
      const relativeRef = parseRef(record.args[1]);
      const relativeSummary = relativeRef == null ? null : resolve(relativeRef);
      const relative =
        relativeRef == null
          ? identityMatrix()
          : (relativeSummary?.matrix ??
            resolveAxisPlacement(detailById, relativeRef));
      const parent = resolve(parentRef);
      const parentMatrix =
        parent?.matrix ?? resolveAxisPlacement(detailById, parentRef);
      if (relative) {
        const matrix = parentMatrix
          ? composePlacement(parentMatrix, relative)
          : relative;
        result = {
          placementRef: `#${id}`,
          matrix,
          position: [matrix[12], matrix[13], matrix[14]],
          ...(unit.name ? { unit: unit.name } : {}),
          ...(unit.scaleToMetres != null
            ? { unitScaleToMetres: unit.scaleToMetres }
            : {}),
        };
      }
    }
    resolving.delete(id);
    cache.set(id, result);
    return result;
  };

  return { resolve };
}

function resolveAxisPlacement(
  detailById: ReadonlyMap<number, RawIfcEntity>,
  id: number | null,
): number[] | null {
  if (id == null) return null;
  const record = detailById.get(id);
  if (!record) return null;
  if (record.ifcType === "IFCAXIS2PLACEMENT3D") {
    const origin = parsePoint(
      detailById.get(parseRef(record.args[0]) ?? -1),
    ) ?? [0, 0, 0];
    const z = normalizeVector(
      parseDirection(detailById.get(parseRef(record.args[1]) ?? -1)) ?? [
        0, 0, 1,
      ],
      [0, 0, 1],
    );
    let x = parseDirection(detailById.get(parseRef(record.args[2]) ?? -1)) ?? [
      1, 0, 0,
    ];
    x = normalizeVector(subtract(x, scaleVector(z, dot(z, x))), [1, 0, 0]);
    const y = cross(z, x);
    return matrixFromBasis(x, y, z, origin);
  }
  if (record.ifcType === "IFCAXIS2PLACEMENT2D") {
    const point = parsePoint(
      detailById.get(parseRef(record.args[0]) ?? -1),
    ) ?? [0, 0, 0];
    const ref = normalizeVector(
      parseDirection(detailById.get(parseRef(record.args[1]) ?? -1)) ?? [
        1, 0, 0,
      ],
      [1, 0, 0],
    );
    const y: Vec3 = [-ref[1], ref[0], 0];
    return matrixFromBasis(ref, y, [0, 0, 1], point);
  }
  return null;
}

function parsePoint(record: RawIfcEntity | undefined): Vec3 | null {
  if (!record || record.ifcType !== "IFCCARTESIANPOINT") return null;
  const values =
    record.args[0]?.match(/[-+]?\d*\.?\d+(?:[Ee][-+]?\d+)?/g)?.map(Number) ??
    [];
  return values.length >= 3 && values.slice(0, 3).every(Number.isFinite)
    ? [values[0], values[1], values[2]]
    : null;
}

function parseDirection(record: RawIfcEntity | undefined): Vec3 | null {
  if (!record || record.ifcType !== "IFCDIRECTION") return null;
  const values =
    record.args[0]?.match(/[-+]?\d*\.?\d+(?:[Ee][-+]?\d+)?/g)?.map(Number) ??
    [];
  return values.length >= 3 && values.slice(0, 3).every(Number.isFinite)
    ? [values[0], values[1], values[2]]
    : values.length >= 2 && values.slice(0, 2).every(Number.isFinite)
      ? [values[0], values[1], 0]
      : null;
}

function matrixFromBasis(x: Vec3, y: Vec3, z: Vec3, origin: Vec3): number[] {
  return [
    x[0],
    x[1],
    x[2],
    0,
    y[0],
    y[1],
    y[2],
    0,
    z[0],
    z[1],
    z[2],
    0,
    origin[0],
    origin[1],
    origin[2],
    1,
  ];
}

function dot(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function subtract(a: Vec3, b: Vec3): Vec3 {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

function scaleVector(a: Vec3, scale: number): Vec3 {
  return [a[0] * scale, a[1] * scale, a[2] * scale];
}

function cross(a: Vec3, b: Vec3): Vec3 {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

function normalizeVector(value: Vec3, fallback: Vec3): Vec3 {
  const length = Math.hypot(value[0], value[1], value[2]);
  return length > 1e-12
    ? [value[0] / length, value[1] / length, value[2] / length]
    : fallback;
}

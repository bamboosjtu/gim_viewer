/** Minimal ports keep host Three and web-ifc instances owned by their Worker. */
interface Vector {
  x: number;
  y: number;
  z: number;
  fromArray(a: number[]): Vector;
  sub(v: Vector): Vector;
  cross(v: Vector): Vector;
  crossVectors(a: Vector, b: Vector): Vector;
  dot(v: Vector): number;
  normalize(): Vector;
  lengthSq(): number;
}
type VectorConstructor = new (x?: number, y?: number, z?: number) => Vector;
interface Reader {
  GetLine(model: number, id: number, flatten: boolean): unknown;
  GetLineIDsWithType(
    model: number,
    type: number,
  ): { size(): number; get(i: number): number };
  GetNameFromTypeCode(type: number): string;
}
interface OpeningRelation {
  id: number;
  host: number;
  opening: number;
}
interface RegionSettings {
  openingRelations: OpeningRelation[];
  unitScale: number;
}
function releaseIfcVector(value: { delete?: () => void; size(): number }) {
  value.delete?.();
}
type Scalar = number | string | { value: number | string } | null;
interface IfcRow {
  type: number;
  GlobalId?: { value: string };
  Name?: { value: string };
  Prefix?: Scalar;
  UnitType?: Scalar;
  Operator?: Scalar;
  RepresentationIdentifier?: Scalar;
  RelatingBuildingElement: Scalar;
  RelatedOpeningElement: Scalar;
  ConversionFactor: Scalar;
  ValueComponent: Scalar;
  UnitComponent: Scalar;
  UnitsInContext: Scalar;
  Units: Scalar[];
  Outer: Scalar;
  CfsFaces?: Scalar[];
  Bounds?: Scalar[];
  Bound: Scalar;
  Polygon?: Scalar[];
  Coordinates: Scalar[];
  FirstOperand: Scalar;
  SecondOperand: Scalar;
  SweptArea: Scalar;
  Radius: Scalar;
  XDim: Scalar;
  YDim: Scalar;
  OuterCurve: Scalar;
  Points?: Scalar[];
  Representation: Scalar;
  Representations?: Scalar[];
  Items?: Scalar[];
}
const scalarValue = (v: Scalar | undefined) =>
  typeof v === "object" ? v?.value : v;
const ref = (v: Scalar) => Number(scalarValue(v));
const text = (v: Scalar | undefined) => String(scalarValue(v) ?? "");
export function readRegionalSemantics(
  api: Reader,
  model: number,
  IFCRELVOIDSELEMENT: number,
  IFCPROJECT: number,
): RegionSettings {
  const line = (v: Scalar) => api.GetLine(model, ref(v), false) as IfcRow;
  const openingRelations: OpeningRelation[] = [],
    ids = api.GetLineIDsWithType(model, IFCRELVOIDSELEMENT);
  try {
    for (let i = 0; i < ids.size(); i++) {
      const id = ids.get(i),
        r = line(id);
      openingRelations.push({
        id,
        host: ref(r.RelatingBuildingElement),
        opening: ref(r.RelatedOpeningElement),
      });
    }
  } finally {
    releaseIfcVector(ids);
  }
  const unit = (u: IfcRow, depth = 0): number => {
    if (depth > 8) return NaN;
    const kind = api.GetNameFromTypeCode(u.type).toUpperCase();
    if (kind === "IFCSIUNIT" && text(u.Name) === "METRE")
      return (
        (
          {
            "": 1,
            MILLI: 0.001,
            CENTI: 0.01,
            DECI: 0.1,
            MICRO: 1e-6,
            KILO: 1000,
          } as Record<string, number>
        )[text(u.Prefix)] ?? NaN
      );
    if (kind === "IFCCONVERSIONBASEDUNIT") {
      const conversion = line(u.ConversionFactor);
      return (
        ref(conversion.ValueComponent) *
        unit(line(conversion.UnitComponent), depth + 1)
      );
    }
    return NaN;
  };
  const projects = api.GetLineIDsWithType(model, IFCPROJECT);
  let unitScale = NaN;
  try {
    if (projects.size() === 1) {
      const p = line(projects.get(0)),
        lengths = line(p.UnitsInContext)
          .Units.map(line)
          .filter((u) => text(u.UnitType) === "LENGTHUNIT");
      if (lengths.length === 1) unitScale = unit(lengths[0]);
    }
  } finally {
    releaseIfcVector(projects);
  }
  return { openingRelations, unitScale };
}
type ReaderLine = (v: Scalar) => IfcRow;
interface Piece {
  points: number[][];
  loops: number[][][];
}
function connectedPieces(solid: IfcRow, line: ReaderLine) {
  const polygons: { ids: number[]; points: number[][] }[] = [],
    vertices = new Map<number, number[]>(),
    parent = new Map<number, number>();
  const find = (id: number): number => {
    const p = parent.get(id)!;
    if (p !== id) parent.set(id, find(p));
    return parent.get(id)!;
  };
  for (const f of line(solid.Outer).CfsFaces ?? []) {
    for (const b of line(f).Bounds ?? []) {
      const loop = line(line(b).Bound);
      if (!loop.Polygon) return null;
      const ids = loop.Polygon.map(ref);
      for (const id of ids) {
        if (!parent.has(id)) parent.set(id, id);
        if (!vertices.has(id)) vertices.set(id, line(id).Coordinates.map(ref));
      }
      for (const id of ids) parent.set(find(id), find(ids[0]));
      polygons.push({
        ids,
        points: ids.map((id: number) => vertices.get(id)!),
      });
    }
  }
  const pieces = new Map<number, { points: number[][]; loops: number[][][] }>();
  for (const [id, p] of vertices) {
    const root = find(id);
    if (!pieces.has(root)) pieces.set(root, { points: [], loops: [] });
    pieces.get(root)!.points.push(p);
  }
  for (const polygon of polygons)
    pieces.get(find(polygon.ids[0]))!.loops.push(polygon.points);
  return pieces.values();
}
function capWidth(
  piece: Piece,
  polygon: number[][],
  unit: number,
  Vector3: VectorConstructor,
): number | null {
  const origin = new Vector3().fromArray(polygon[0]);
  let normal: Vector | null = null;
  for (let i = 1; i < polygon.length - 1; i++) {
    const n = new Vector3()
      .fromArray(polygon[i])
      .sub(origin)
      .cross(new Vector3().fromArray(polygon[i + 1]).sub(origin));
    if (n.lengthSq() > 1e-12) {
      normal = n.normalize();
      break;
    }
  }
  if (!normal) return null;
  const x = new Vector3(
      Math.abs(normal.x) < 0.8 ? 1 : 0,
      Math.abs(normal.x) < 0.8 ? 0 : 1,
      0,
    )
      .cross(normal)
      .normalize(),
    y = new Vector3().crossVectors(normal, x);
  const points = piece.points.map((p) => {
    const v = new Vector3().fromArray(p).sub(origin);
    return [v.dot(x), v.dot(y), v.dot(normal)];
  });
  const lo = [0, 1, 2].map((i) => Math.min(...points.map((p) => p[i]))),
    hi = [0, 1, 2].map((i) => Math.max(...points.map((p) => p[i]))),
    epsilon = Math.max(1e-5, (hi[2] - lo[2]) * 1e-7),
    caps = [new Set<string>(), new Set<string>()];
  let valid = true;
  for (const p of points) {
    const end =
      Math.abs(p[2] - lo[2]) <= epsilon
        ? 0
        : Math.abs(p[2] - hi[2]) <= epsilon
          ? 1
          : -1;
    if (end < 0) {
      valid = false;
      break;
    }
    caps[end].add([0, 1].map((i) => Math.round(p[i] / epsilon)).join(","));
  }
  if (
    valid &&
    caps[0].size === caps[1].size &&
    [...caps[0]].every((p) => caps[1].has(p))
  ) {
    return Math.max(hi[0] - lo[0], hi[1] - lo[1]) * unit;
  }
  return null;
}
function brepWidth(
  solid: IfcRow,
  line: ReaderLine,
  unit: number,
  Vector3: VectorConstructor,
) {
  const pieces = connectedPieces(solid, line);
  if (!pieces) return null;
  let maximum = 0;
  for (const piece of pieces) {
    if (
      piece.points.some(
        (p) => p.length !== 3 || p.some((v) => !Number.isFinite(v)),
      )
    )
      return null;
    let width: number | null = null;
    for (const polygon of piece.loops) {
      if (polygon.length > 4) width = capWidth(piece, polygon, unit, Vector3);
      if (width !== null) break;
    }
    if (width === null) return null;
    maximum = Math.max(maximum, width);
  }
  return maximum || null;
}
function cachedLines(api: Reader, model: number) {
  const rows = new Map<number, IfcRow>(),
    line = (v: Scalar) => {
      const id = ref(v);
      if (!rows.has(id)) rows.set(id, api.GetLine(model, id, false) as IfcRow);
      return rows.get(id)!;
    };
  return line;
}
function openingWidth(
  api: Reader,
  line: ReaderLine,
  index: RegionSettings,
  Vector3: VectorConstructor,
) {
  const size = (item: Scalar, seen = new Set<number>()): number | null => {
    const id = ref(item);
    if (!id || seen.has(id) || seen.size > 64) return null;
    seen.add(id);
    const solid = line(id),
      type = api.GetNameFromTypeCode(solid.type).toUpperCase();
    if (type === "IFCFACETEDBREP")
      return brepWidth(solid, line, index.unitScale, Vector3);
    if (type === "IFCBOOLEANRESULT" && text(solid.Operator) === "UNION") {
      const a = size(solid.FirstOperand, new Set(seen)),
        b = size(solid.SecondOperand, new Set(seen));
      return a === null || b === null ? null : Math.max(a, b);
    }
    if (type !== "IFCEXTRUDEDAREASOLID") return null;
    const profile = line(solid.SweptArea),
      kind = api.GetNameFromTypeCode(profile.type).toUpperCase();
    if (kind === "IFCCIRCLEPROFILEDEF")
      return 2 * ref(profile.Radius) * index.unitScale;
    if (kind === "IFCRECTANGLEPROFILEDEF")
      return Math.max(ref(profile.XDim), ref(profile.YDim)) * index.unitScale;
    if (kind !== "IFCARBITRARYCLOSEDPROFILEDEF") return null;
    const curve = line(profile.OuterCurve);
    if (!Array.isArray(curve.Points)) return null;
    const points = curve.Points.map((p) => line(p).Coordinates.map(ref));
    return (
      Math.max(
        ...[0, 1].map(
          (i) =>
            Math.max(...points.map((p: number[]) => p[i])) -
            Math.min(...points.map((p: number[]) => p[i])),
        ),
      ) * index.unitScale
    );
  };
  return size;
}
export function classifyRegionalOpenings(
  api: Reader,
  model: number,
  index: RegionSettings,
  hosts: Set<number>,
  Vector3: VectorConstructor,
): { small: number[]; retained: number; unknown: number } {
  const line = cachedLines(api, model);
  const size = openingWidth(api, line, index, Vector3);
  const result = { small: [] as number[], retained: 0, unknown: 0 };
  for (const relation of index.openingRelations.filter((r) =>
    hosts.has(r.host),
  )) {
    try {
      const opening = line(relation.opening),
        reps = line(opening.Representation).Representations,
        sizes: number[] = [];
      let unknown = false;
      for (const r of reps ?? []) {
        const rep = line(r);
        if (text(rep.RepresentationIdentifier).toUpperCase() !== "BODY")
          continue;
        for (const item of rep.Items ?? []) {
          const width = size(item);
          if (width === null || !Number.isFinite(width) || width <= 0)
            unknown = true;
          else sizes.push(width);
        }
      }
      if (!unknown && sizes.length && Math.max(...sizes) <= 0.05)
        result.small.push(relation.id);
      else {
        result.retained++;
        if (unknown || !sizes.length) result.unknown++;
      }
    } catch {
      result.retained++;
      result.unknown++;
    }
  }
  return result;
}

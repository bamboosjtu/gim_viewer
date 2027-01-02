import type { indexIfcStep } from "../../parser/indexIfcStep.js";
import { isIfcNavigationObjectType } from "../ifcProductTypes.js";

type Index = ReturnType<typeof indexIfcStep>;
const spatial = new Set([
  "IFCSITE",
  "IFCBUILDING",
  "IFCBUILDINGSTOREY",
  "IFCSPACE",
]);
const ref = (value?: string) =>
  /^#\d+$/.test(value ?? "") ? Number(value!.slice(1)) : null;
function references(value?: string) {
  if (!value || !/^\(\s*#\d+(?:\s*,\s*#\d+)*\s*\)$/.test(value)) return [];
  return [...value.matchAll(/#(\d+)/g)].map((m) => Number(m[1]));
}

// Positive evidence for drawing annotations. A name, a file size or a missing
// triangle stream cannot establish this. Unknown representation types stay open.
function planar(index: Index, id: number) {
  const shape = index.get(id);
  if (
    shape?.ifcType !== "IFCSHAPEREPRESENTATION" ||
    shape.args[2]?.toUpperCase() !== "'ANNOTATION2D'"
  )
    return false;
  const items = references(shape.args[3]);
  if (!items.length || !index.rows.has(ref(shape.args[0]) ?? -1)) return false;
  return items.every((item) => {
    const set = index.get(item);
    const lines =
      set?.ifcType === "IFCGEOMETRICCURVESET"
        ? references(set.args[0])
        : [item];
    return (
      lines.length > 0 &&
      lines.every((line) => {
        const curve = index.get(line);
        if (curve?.ifcType !== "IFCPOLYLINE") return false;
        const points = references(curve.args[0]);
        return (
          points.length >= 2 &&
          points.every((p) => {
            const point = index.get(p);
            if (point?.ifcType !== "IFCCARTESIANPOINT") return false;
            const xy = /^\(([^,()]+),([^,()]+)\)$/.exec(point.args[0] ?? "");
            return (
              !!xy &&
              xy.slice(1).every((v) => !!v.trim() && Number.isFinite(Number(v)))
            );
          })
        );
      })
    );
  });
}

/** Source observations only. Absence of a body is not a delivery rule. */
export function ifcRepresentationEvidence(index: Index) {
  let project = false,
    spaces = 0,
    annotations = 0,
    other = false;
  const shapes = new Set<number>(),
    definitions = new Set<number>();
  const planShapes = new Set<number>(),
    planDefinitions = new Set<number>();
  const missing: { owner: number; target: number }[] = [];
  for (const { expressId, ifcType } of index.rows.values()) {
    if (ifcType === "IFCPROJECT") project = true;
    if (ifcType === "IFCSHAPEREPRESENTATION") shapes.add(expressId);
    if (ifcType === "IFCPRODUCTDEFINITIONSHAPE") definitions.add(expressId);
    if (
      /^IFC(?:REPRESENTATIONMAP|MAPPEDITEM|PRODUCTREPRESENTATION|SHAPEMODEL|TOPOLOGYREPRESENTATION|GRID)$/.test(
        ifcType,
      )
    )
      other = true;
    inspectProduct(expressId, ifcType);
  }
  function inspectProduct(expressId: number, ifcType: string) {
    const isSpace = spatial.has(ifcType);
    if (!isSpace && !isIfcNavigationObjectType(ifcType)) return;
    const value = index.get(expressId)!.args[6];
    if (isSpace) spaces++;
    if (!isSpace || value !== "$") {
      if (ifcType !== "IFCANNOTATION") other = true;
    }
    const target = ref(value);
    if (target === null) {
      if (value !== "$" || !isSpace) other = true;
      return;
    }
    const record = index.rows.get(target);
    if (!record) missing.push({ owner: expressId, target });
    if (
      ifcType !== "IFCANNOTATION" ||
      record?.ifcType !== "IFCPRODUCTDEFINITIONSHAPE"
    ) {
      other = true;
      return;
    }
    annotations++;
    planDefinitions.add(target);
    const ids = references(index.get(target)!.args[2]);
    if (!ids.length) other = true;
    for (const id of ids) planShapes.add(id);
  }
  const proven =
    project &&
    spaces > 0 &&
    !other &&
    !missing.length &&
    definitions.size === planDefinitions.size &&
    shapes.size === planShapes.size &&
    [...planShapes].every((id) => planar(index, id)) &&
    !index.diagnostics.length;
  const nonMesh = !proven
    ? undefined
    : annotations
      ? ("plan-annotations" as const)
      : ("spatial-only" as const);
  return { nonMesh, annotations, spaces, missing };
}

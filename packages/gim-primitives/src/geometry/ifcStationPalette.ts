import {
  paintChannels,
  stationColorMode,
  stationPaint,
} from "./stationPalette.js";

interface Ids {
  size(): number;
  get(i: number): number;
  delete?(): void;
}
interface Reader {
  GetLine(model: number, id: number, recursive?: boolean): unknown;
  GetNameFromTypeCode(code: number): string;
  GetTypeCodeFromName(name: string): number;
  GetLineIDsWithType(model: number, type: number, inherited?: boolean): Ids;
}
interface Placement {
  geometryExpressID: number;
  color: { x: number; y: number; z: number; w: number };
}
interface Flat {
  expressID: number;
  geometries: { get(i: number): Placement; size(): number };
  delete(): void;
}
type Row = Record<
  string,
  { value?: string | number } | { value: number }[] | number | undefined
>;
const field = (row: Row, name: string) =>
  (row[name] as { value?: string | number } | undefined)?.value;
const refs = (row: Row, key: string) =>
  (Array.isArray(row[key]) ? row[key] : []).map((ref) => ref.value);
interface TextureIndex {
  items: Set<number>;
  mapped: Set<number>;
  products: Set<number>;
}
const textures = new WeakMap<Reader, Map<number, TextureIndex>>();
const systems = new WeakMap<Reader, Map<number, Map<number, string[]>>>();
export function forgetIfcPalette(api: Reader) {
  textures.delete(api);
  systems.delete(api);
}

function ids(api: Reader, model: number, name: string) {
  const vector = api.GetLineIDsWithType(
    model,
    api.GetTypeCodeFromName(name),
    true,
  );
  try {
    return Array.from({ length: vector.size() }, (_, i) => vector.get(i));
  } finally {
    vector.delete?.();
  }
}
/** Index only explicit texture assignments. The ordinary untextured path never walks styles. */
function textureItems(api: Reader, model: number) {
  let models = textures.get(api);
  if (!models) textures.set(api, (models = new Map<number, TextureIndex>()));
  const known = models.get(model);
  if (known) return known;
  const items = new Set<number>();
  const read = (id: number) => (api.GetLine(model, id, false) ?? {}) as Row;
  const styles = new Set(ids(api, model, "IFCSURFACESTYLEWITHTEXTURES"));
  for (const kind of ["IFCINDEXEDTEXTUREMAP", "IFCTEXTUREMAP"]) {
    for (const id of ids(api, model, kind)) {
      const target = field(read(id), "MappedTo");
      if (typeof target === "number") items.add(target);
    }
  }
  const mapped = new Set<number>(),
    products = new Set<number>();
  if (styles.size) {
    const styled = collectStyledItems(api, model, read, styles, items);
    for (const id of items)
      if (typeof field(read(id), "MappingSource") === "number") mapped.add(id);
    collectTexturedProducts(api, model, read, styled, products);
  }
  const index = { items, mapped, products };
  models.set(model, index);
  return index;
}
type ReadRow = (id: number) => Row;
function collectStyledItems(
  api: Reader,
  model: number,
  read: ReadRow,
  styles: Set<number>,
  items: Set<number>,
) {
  for (const kind of ["IFCSURFACESTYLE", "IFCPRESENTATIONSTYLEASSIGNMENT"]) {
    for (const id of ids(api, model, kind))
      if (refs(read(id), "Styles").some((s) => styles.has(s))) styles.add(id);
  }
  const unbound = new Set<number>();
  for (const id of ids(api, model, "IFCSTYLEDITEM")) {
    const row = read(id);
    if (!refs(row, "Styles").some((s) => styles.has(s))) continue;
    const target = field(row, "Item");
    if (typeof target === "number") items.add(target);
    else unbound.add(id);
  }
  return unbound;
}
function collectTexturedProducts(
  api: Reader,
  model: number,
  read: ReadRow,
  styled: Set<number>,
  products: Set<number>,
) {
  if (!styled.size) return;
  const materials = new Set<number>();
  for (const id of ids(api, model, "IFCMATERIALDEFINITIONREPRESENTATION")) {
    const row = read(id),
      material = field(row, "RepresentedMaterial");
    if (
      typeof material === "number" &&
      refs(row, "Representations").some((rep) =>
        refs(read(rep), "Items").some((item) => styled.has(item)),
      )
    )
      materials.add(material);
  }
  if (!materials.size) return;
  for (const id of ids(api, model, "IFCRELASSOCIATESMATERIAL")) {
    const row = read(id);
    if (materials.has(Number(field(row, "RelatingMaterial"))))
      for (const obj of refs(row, "RelatedObjects")) products.add(obj);
  }
}
// A style on an IfcMappedItem belongs only to placements reached through that occurrence.
function mappedTextureParts(index: TextureIndex, product: Row, read: ReadRow) {
  if (!index.mapped.size) return index.items;
  const repr = field(product, "Representation");
  if (typeof repr !== "number") return index.items;
  const selected = new Set<number>();
  const visited = [new Set<number>(), new Set<number>()];
  const stack = refs(read(repr), "Representations").flatMap((r) =>
    refs(read(r), "Items").map((id) => ({ id, styled: false })),
  );
  while (stack.length) {
    const { id, styled } = stack.pop()!;
    const protectedItem = styled || index.mapped.has(id);
    const seen = visited[Number(protectedItem)];
    if (seen.has(id)) continue;
    seen.add(id);
    if (protectedItem) selected.add(id);
    const source = field(read(id), "MappingSource");
    if (typeof source !== "number") continue;
    const shape = field(read(source), "MappedRepresentation");
    if (typeof shape === "number")
      for (const part of refs(read(shape), "Items"))
        stack.push({ id: part, styled: protectedItem });
  }
  return selected;
}
function systemIndex(api: Reader, model: number) {
  let models = systems.get(api);
  if (!models)
    systems.set(api, (models = new Map<number, Map<number, string[]>>()));
  const previous = models.get(model);
  if (previous) return previous;
  const assignments = new Map<number, string[]>();
  for (const id of ids(api, model, "IFCRELASSIGNSTOGROUP")) {
    const row = (api.GetLine(model, id, false) ?? {}) as Row;
    const target = field(row, "RelatingGroup");
    if (typeof target !== "number") continue;
    const group = (api.GetLine(model, target, false) ?? {}) as Row;
    if (
      !/^(?:IFCSYSTEM|IFCDISTRIBUTIONSYSTEM|IFCDISTRIBUTIONCIRCUIT)$/.test(
        api.GetNameFromTypeCode(Number(group.type)),
      )
    )
      continue;
    const labels = ["PredefinedType", "Name", "LongName", "ObjectType"].map(
      (k) => String(field(group, k) ?? ""),
    );
    for (const member of refs(row, "RelatedObjects"))
      assignments.set(member, [...(assignments.get(member) ?? []), ...labels]);
  }
  models.set(model, assignments);
  return assignments;
}
const linearize = (v: number) =>
  v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;

/** Fragments stores sRGB bytes; the detailed Three meshes consume linear RGB. */
export function stationIfcMesh<T extends Flat>(
  api: Reader,
  model: number,
  flat: T,
  linear = false,
  entity?: unknown,
): T {
  if (stationColorMode() !== "standard") return flat;
  try {
    return applyIfcPaint(api, model, flat, linear, entity);
  } catch {
    return flat;
  }
}
function applyIfcPaint<T extends Flat>(
  api: Reader,
  model: number,
  flat: T,
  linear: boolean,
  entity?: unknown,
): T {
  const row = (entity ?? api.GetLine(model, flat.expressID, false)) as
    Row | undefined;
  if (!row) return flat;
  const type = api.GetNameFromTypeCode(Number(row.type));
  const name = String(field(row, "Name") ?? ""),
    objectType = String(field(row, "ObjectType") ?? "");
  const predefined = String(field(row, "PredefinedType") ?? "");
  const paint = stationPaint(
    [name, objectType, type + "." + predefined, type],
    objectType,
    () => systemIndex(api, model).get(flat.expressID) ?? [],
  );
  if (!paint) return flat;
  const indexed = textureItems(api, model);
  if (indexed.products.has(flat.expressID)) return flat;
  const textured = mappedTextureParts(
    indexed,
    row,
    (id) => (api.GetLine(model, id, false) ?? {}) as Row,
  );
  const { r, g, b } = paintChannels(paint);
  const channel = (v: number) => (linear ? linearize(v / 255) : v / 255);
  const color = {
    x: channel(r),
    y: channel(g),
    z: channel(b),
    w: paint.opacity,
  };
  const vector = flat.geometries;
  const get = (i: number) => {
    const placed = vector.get(i);
    return indexed.items.has(placed.geometryExpressID) ||
      textured.has(placed.geometryExpressID)
      ? placed
      : { ...placed, color };
  };
  return {
    ...flat,
    expressID: flat.expressID,
    delete: () => flat.delete(),
    geometries: {
      size: () => vector.size(),
      get,
      *[Symbol.iterator]() {
        for (let i = 0; i < vector.size(); i++) yield get(i);
      },
    },
  };
}

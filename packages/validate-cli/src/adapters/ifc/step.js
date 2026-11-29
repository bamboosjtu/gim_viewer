import {
  scanIfcEntityBoundaries,
  materializeIfcEntity,
  decodeIfcString,
} from "@gim/gim-sdk/parser";
import {
  createIfcModelId,
  isIfcNavigationObjectType,
  isIfcInternalDefinitionType,
} from "@gim/gim-sdk/source";

export const textValue = (s) =>
  s && s.startsWith("'") && s.endsWith("'")
    ? decodeIfcString(s.slice(1, -1).replaceAll("''", "'"))
    : "";
const ref = (v) => (/^#\d+$/.test(v ?? "") ? Number(v.slice(1)) : null);
const refs = (v) =>
  [...(v ?? "").replace(/'(?:[^']|'')*'/g, "").matchAll(/#(\d+)/g)].map((m) =>
    Number(m[1]),
  );
function append(map, key, value) {
  const list = map.get(key) ?? [];
  list.push(value);
  map.set(key, list);
}
function scan(text) {
  const rows = new Map(),
    cache = new Map(),
    diagnostics = [];
  scanIfcEntityBoundaries(text, (expressId, ifcType, bodyStart, bodyEnd) => {
    if (rows.has(expressId))
      throw new Error("Duplicate IFC expressId #" + expressId);
    rows.set(expressId, { expressId, ifcType, bodyStart, bodyEnd });
  });
  if (!rows.size)
    throw new Error("IFC DATA section contains no readable entities");
  function get(id) {
    if (!rows.has(id)) return;
    if (!cache.has(id)) cache.set(id, materializeIfcEntity(text, rows.get(id)));
    return cache.get(id);
  }
  return { rows, get, diagnostics };
}
function relations(index) {
  const props = new Map(),
    parents = new Map(),
    spaces = new Map(),
    hosts = new Map();
  for (const { expressId, ifcType } of index.rows.values()) {
    if (
      ![
        "IFCRELDEFINESBYPROPERTIES",
        "IFCRELDEFINESBYTYPE",
        "IFCRELAGGREGATES",
        "IFCRELNESTS",
        "IFCRELCONTAINEDINSPATIALSTRUCTURE",
        "IFCRELVOIDSELEMENT",
        "IFCRELFILLSELEMENT",
      ].includes(ifcType)
    )
      continue;
    const { args } = index.get(expressId);
    if (
      args.length < 6 ||
      (!refs(args[4]).length && ifcType.startsWith("IFCRELDEFINES")) ||
      (!refs(args[5]).length && ifcType.startsWith("IFCRELDEFINES"))
    ) {
      index.diagnostics.push({ code: "incomplete-relationship", expressId });
      continue;
    }
    if (
      ifcType === "IFCRELDEFINESBYPROPERTIES" ||
      ifcType === "IFCRELDEFINESBYTYPE"
    ) {
      for (const id of refs(args[4]))
        for (const dest of refs(args[5]))
          append(props, id, {
            dest,
            kind: ifcType === "IFCRELDEFINESBYTYPE" ? "type" : "instance",
            relationId: expressId,
          });
    } else if (ifcType === "IFCRELCONTAINEDINSPATIALSTRUCTURE") {
      for (const id of refs(args[4])) append(spaces, id, ref(args[5]));
    } else if (ifcType === "IFCRELAGGREGATES" || ifcType === "IFCRELNESTS") {
      for (const id of refs(args[5])) append(parents, id, ref(args[4]));
    } else append(hosts, ref(args[5]), ref(args[4]));
  }
  return { props, parents, spaces, hosts };
}
function unitName(raw, index) {
  const unit = index.get(ref(raw));
  if (unit?.ifcType === "IFCSIUNIT")
    return unit.args
      .slice(2, 4)
      .filter((v) => v !== "$")
      .map((v) => v.replaceAll(".", ""))
      .join("");
  return raw && raw !== "$" ? raw : undefined;
}
function propertyValue(row, index) {
  if (!row) return;
  const single = row.ifcType === "IFCPROPERTYSINGLEVALUE";
  if (
    !single &&
    !/^IFCQUANTITY(?:LENGTH|AREA|VOLUME|COUNT|WEIGHT|TIME|NUMBER)$/.test(
      row.ifcType,
    )
  )
    return;
  const raw = row.args[single ? 2 : 3],
    name = textValue(row.args[0]);
  if (raw === undefined || !name) return;
  const typed = /^([A-Z0-9_]+)\(([\s\S]*)\)$/i.exec(raw);
  const value = typed ? typed[2] : raw;
  return {
    id: row.expressId,
    name,
    raw,
    value:
      value === "$" ? "" : value.startsWith("'") ? textValue(value) : value,
    unit: unitName(row.args[single ? 3 : 2], index),
    dataType: typed?.[1] ?? row.ifcType,
  };
}
function group(index, id, applicability) {
  const p = index.get(id);
  const quantity = p?.ifcType === "IFCELEMENTQUANTITY";
  if (!p || (!quantity && p.ifcType !== "IFCPROPERTYSET")) return;
  const children = p.args[quantity ? 5 : 4];
  const ids = refs(children),
    values = ids
      .map((id) => propertyValue(index.get(id), index))
      .filter(Boolean);
  return {
    id,
    name: textValue(p.args[2]),
    kind: quantity ? "quantity" : "property",
    applicability,
    values,
    truncated:
      !children || !children.startsWith("(") || values.length !== ids.length,
  };
}
function groupsFor(index, assignments) {
  const groups = [],
    seen = new Set();
  let complete = true;
  for (const edge of assignments ?? []) {
    const owner = index.get(edge.dest);
    if (!owner) {
      complete = false;
      continue;
    }
    if (
      edge.kind === "type" &&
      owner.args[5] !== "$" &&
      !owner.args[5]?.startsWith("(")
    ) {
      complete = false;
      continue;
    }
    const ids = edge.kind === "type" ? refs(owner.args[5]) : [edge.dest];
    for (const id of ids) {
      const key = edge.kind + ":" + id;
      if (seen.has(key)) continue;
      seen.add(key);
      const g = group(index, id, edge.kind);
      if (g) groups.push(g);
      else complete = false;
    }
  }
  return { groups, complete };
}
export function readIfcMetadata(text, path) {
  const schema = /\bFILE_SCHEMA\s*\(\s*\(\s*'([^']+)'/i
    .exec(text)?.[1]
    ?.toUpperCase();
  if (!["IFC4", "IFC2X3"].includes(schema))
    throw Error("未验证 IFC schema " + (schema ?? "unknown"));
  const modelId = createIfcModelId(path),
    index = scan(text),
    rel = relations(index),
    objects = [],
    nodes = [];
  const kinds = {
    IFCPROJECT: "project",
    IFCSITE: "site",
    IFCBUILDING: "building",
    IFCBUILDINGSTOREY: "storey",
    IFCSPACE: "space",
  };
  const projectUnits = new Map();
  const key = (id) => "ifc:" + modelId + ":object:" + id;
  const spatial = (id) => "ifc:" + modelId + ":spatial:" + id;
  for (const { expressId, ifcType } of index.rows.values()) {
    if (kinds[ifcType]) {
      const { args } = index.get(expressId);
      const parent = rel.parents.get(expressId) ?? [];
      nodes.push({
        modelId,
        expressId,
        ifcType,
        kind: kinds[ifcType],
        key: spatial(expressId),
        globalId: textValue(args[0]),
        name: textValue(args[2]) || ifcType,
        parentKey: parent.length === 1 ? spatial(parent[0]) : null,
        sourcePath: path,
      });
      if (ifcType === "IFCPROJECT") {
        const assignment = index.get(ref(args[8]));
        if (assignment?.ifcType === "IFCUNITASSIGNMENT")
          for (const id of refs(assignment.args[0])) {
            const unit = index.get(id);
            if (unit?.ifcType === "IFCSIUNIT")
              projectUnits.set(unit.args[1], unitName("#" + id, index));
          }
      }
      continue;
    }
    if (
      isIfcInternalDefinitionType(ifcType) ||
      !(isIfcNavigationObjectType(ifcType) || rel.spaces.has(expressId))
    )
      continue;
    const { args } = index.get(expressId);
    if (args.length < 7) {
      index.diagnostics.push({ code: "incomplete-product", expressId });
      continue;
    }
    const { groups, complete } = groupsFor(index, rel.props.get(expressId));
    const parent = rel.parents.get(expressId) ?? [],
      host = rel.hosts.get(expressId) ?? [],
      spatialKeys = (rel.spaces.get(expressId) ?? [])
        .filter((id) => id != null)
        .map(spatial);
    const name = textValue(args[2]),
      globalId = textValue(args[0]);
    objects.push({
      key: key(expressId),
      modelId,
      expressId,
      ifcType,
      globalId,
      name: name || ifcType,
      sourceName: name,
      description: textValue(args[3]),
      objectType: textValue(args[4]),
      tag: textValue(args[7]),
      parentObjectKey: parent.length === 1 ? key(parent[0]) : null,
      childObjectKeys: [],
      hostObjectKey: host.length === 1 ? key(host[0]) : null,
      spatialKey: spatialKeys[0] ?? null,
      spatialKeys,
      spatialContainment: spatialKeys.length ? "direct" : null,
      relationshipCount: 0,
      representationRef: args[6],
      geometryStatus: ref(args[6]) ? "represented" : "unrepresented",
      sourcePath: path,
      propertySets: groups,
      propertyDataDeferred: !complete,
      identityComplete: !!globalId,
    });
  }
  const terminated = /ENDSEC\s*;\s*END-ISO-10303-21\s*;\s*$/i.test(text);
  const relationComplete =
    terminated &&
    !index.diagnostics.some((d) => d.code === "incomplete-relationship");
  if (!relationComplete)
    for (const object of objects) object.propertyDataDeferred = true;
  for (const o of objects)
    for (const g of o.propertySets)
      for (const v of g.values) {
        if (!v.unit && /(?:LENGTH|AREA|VOLUME)(?:MEASURE)?$/.test(v.dataType)) {
          const measure = v.dataType.match(/LENGTH|AREA|VOLUME/)[0];
          v.unit = projectUnits.get("." + measure + "UNIT.");
        }
      }
  return {
    modelId,
    schema,
    entryPath: path,
    objects,
    nodes,
    lengthUnit: projectUnits.get(".LENGTHUNIT."),
    objectEnumerationComplete:
      terminated &&
      !index.diagnostics.some((d) => d.code === "incomplete-product"),
    diagnostics: index.diagnostics,
  };
}

import { declaredField, rawDocument } from "../readers/declarations.js";
import { crossingRecords } from "./modEvidence.js";
import { addFamily, fileEdges } from "./lineEvidenceSources.js";
import { key } from "./snapshot.js";
const ids = {
  railway: "line:annex:铁路",
  building: "line:annex:房屋",
  string: "line:STRING",
  road: "line:annex:等级公路",
  tree: "line:annex:树木/林木区",
  river: "line:annex:河流",
  powerline: "line:annex:与线路相交的架空输电线路",
  "underground-communication-cable": "line:annex:通信线、地下通信线",
};

const foundationTypes = new Map([
  ["挖孔桩基础", "挖孔桩/灌注桩单桩基础"],
  ["灌注桩单桩基础", "挖孔桩/灌注桩单桩基础"],
  ["承台挖孔桩基础", "承台挖孔桩/承台灌注桩基础"],
  ["承台灌注桩基础", "承台挖孔桩/承台灌注桩基础"],
  ...[
    "直锚式岩石锚桩基础",
    "承台式岩石锚桩基础",
    "嵌固式岩石锚桩基础",
    "斜锚式岩石锚桩基础",
    "掏挖基础",
    "台阶基础",
    "台阶底板基础",
    "斜坡底板基础",
    "复合式沉井基础",
    "筏板基础",
    "直埋式基础",
    "钢套筒式基础",
    "装配式直柱固接型基础",
    "装配式直柱铰接型基础",
    "装配式金属支架型基础",
    "装配式混凝土构件支架型基础",
  ].map((label) => [label, label]),
]);

function foundationType(text) {
  const declared = new Set(
    [...text.matchAll(/^[ \t]*TYPE[ \t]*=([^\r\n]*)/gim)].map((match) =>
      match[1].trim(),
    ),
  );
  return declared.size === 1
    ? foundationTypes.get([...declared][0])
    : undefined;
}
function geometry(
  builder,
  target,
  path,
  section,
  key,
  value,
  complete,
  ordinal,
) {
  const s = builder.scope(
    path,
    path,
    section,
    "complete",
    complete ? "ok" : "partial",
    target.id,
  );
  if (!complete)
    builder.diagnostic("partial-mod-evidence", "MOD 记录不足或存在歧义", s);
  const locationId = builder.locate(path, path, {
    kind: "record",
    section,
    field: key,
    ...(ordinal === undefined ? {} : { recordId: ordinal }),
  });
  builder.project.representations.push({
    entityId: target.id,
    scopeId: s.scopeId,
    locationId,
    key,
    value,
    complete,
    recordAddress: [path, section, key, ordinal ?? null],
  });
}
function crossingTopology(builder, source, target, path, single) {
  const d = crossingRecords(source.cache.getText(path));
  if (!d) {
    const s = builder.scope(
      path,
      path,
      "地物拓扑",
      "complete",
      "unsupported",
      target.id,
    );
    builder.diagnostic("point-line-unavailable", "无法取得地物点线原始记录", s);
    return;
  }
  const counts = new Map();
  for (const p of d.points) counts.set(p.id, (counts.get(p.id) ?? 0) + 1);
  const complete = d.complete;
  for (const [i, edge] of d.lines.entries())
    geometry(
      builder,
      target,
      path,
      "地物拓扑",
      "LINE",
      [counts.get(edge.fromId) ?? 0, counts.get(edge.toId) ?? 0],
      complete,
      i,
    );
  if (target.entityTypeId === ids.building)
    geometry(
      builder,
      target,
      path,
      "地物边界",
      "closure",
      d.lines.map((l) => [l.fromId, l.toId]),
      complete &&
        single &&
        d.lines.every(
          (l) => counts.get(l.fromId) === 1 && counts.get(l.toId) === 1,
        ),
    );
}
async function crossing(builder, reader, source, o, node) {
  const entityTypeId =
    o.crossing?.status === "identified" ? ids[o.crossing.kind] : undefined;
  if (!entityTypeId) return false;
  const target = {
    id: o.id,
    name: o.name,
    level: "instance",
    entityTypeId,
    discipline: "line",
    sourceIds: [node.path],
    devices: [],
  };
  builder.project.entities.push(target);
  builder.locate(node.path, node.path, { kind: "line", objectId: o.id });
  for (const fam of await fileEdges(
    reader,
    builder,
    o.id,
    node.path,
    /^BASEFAMILY(?:POINTER|\d*)$/i,
    /\.fam$/i,
  ))
    addFamily(builder, o.id, fam, source.cache, "地物属性");
  if (entityTypeId === ids.railway || entityTypeId === ids.building) {
    const pending = new Set([node.path]),
      found = new Set();
    for (const path of pending) {
      for (const child of await fileEdges(
        reader,
        builder,
        o.id,
        path,
        /^(?:OBJECTMODELPOINTER|SOLIDMODEL|SUBDEVICE)\d*$/i,
        /\.(?:dev|phm|mod)$/i,
      )) {
        if (/\.mod$/i.test(child)) found.add(child);
        else pending.add(child);
      }
    }
    const shapes = [...found];
    for (const path of shapes)
      crossingTopology(builder, source, target, path, shapes.length === 1);
  }
  return true;
}
function stepValues(text) {
  const entries = new Map();
  let duplicates = false;
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*([^=]+?)\s*=\s*(.*?)\s*$/.exec(line);
    if (!m) continue;
    const k = m[1].toUpperCase();
    if (entries.has(k) && entries.get(k) !== m[2]) duplicates = true;
    entries.set(k, m[2]);
  }
  if (entries.get("TYPE") !== "台阶基础") return;
  const n = entries.get("N"),
    number = entries.get("NUMBER");
  const raw = n ?? number;
  const count = raw && /^\d+$/.test(raw) ? Number(raw) : null;
  const dimensions = Object.fromEntries(
    [...entries].filter(([k]) => /^[HBL][1-9][0-9]*$/.test(k)),
  );
  return {
    value: { count, dimensions },
    complete:
      !duplicates &&
      Number.isSafeInteger(count) &&
      count > 0 &&
      (!n || !number || Number(n) === Number(number)),
  };
}
function stringPoints(text) {
  const rows = text
    .split(/\r?\n/)
    .filter((l) => /^\s*g\s*,/i.test(l))
    .map((l) =>
      l
        .trim()
        .split(",")
        .map((v) => v.trim()),
    );
  const complete =
    rows.length > 0 &&
    rows.every(
      (r) =>
        r.length === 5 &&
        /^\d+$/.test(r[1]) &&
        r.slice(2).every((v) => v !== "" && Number.isFinite(Number(v))),
    );
  return { value: rows.map((r) => Number(r[1])), complete };
}
async function templateFact(
  builder,
  reader,
  source,
  tower,
  cbm,
  dev,
  string,
  seen,
) {
  const existing = seen.get(dev);
  if (existing) {
    if (string !== (existing.entityTypeId === ids.string)) return;
    return existing;
  }
  if (string) {
    const doc = await rawDocument(reader, dev);
    const types = new Set(
      doc.fields
        .filter((f) => f.keys[0].toUpperCase() === "DEVICETYPE")
        .map((f) => f.value.trim().toUpperCase()),
    );
    if (types.size !== 1 || !types.has("STRING")) return;
  }
  const refs = await fileEdges(
    reader,
    builder,
    tower.id,
    dev,
    /^SOLIDMODEL\d*$/i,
    /\.(mod|phm)$/i,
  );
  const shapes = new Set();
  for (const ref of refs) {
    if (/\.mod$/i.test(ref)) shapes.add(ref);
    else
      for (const child of await fileEdges(
        reader,
        builder,
        tower.id,
        ref,
        /^(?:SOLIDMODEL|OBJECTMODELPOINTER)\d*$/i,
        /\.mod$/i,
      ))
        shapes.add(child);
  }
  const facts = [];
  const foundTypes = new Set();
  for (const path of shapes) {
    const raw = source.cache.getText(path) ?? "";
    if (!string) {
      const found = foundationType(raw);
      if (found) foundTypes.add(found);
    }
    const fact = string ? stringPoints(raw) : stepValues(raw);
    if (fact) facts.push({ path, ...fact });
  }
  if (!string && foundTypes.size !== 1) return;
  const entityTypeId = string ? ids.string : "line:annex:" + [...foundTypes][0];
  const target = {
    id: dev,
    name: cbm.name,
    entityTypeId,
    level: "template",
    discipline: "line",
    sourceIds: [dev],
    devices: [],
  };
  seen.set(dev, target);
  builder.project.entities.push(target);
  for (const fam of await fileEdges(
    reader,
    builder,
    dev,
    dev,
    /^BASEFAMILY(?:POINTER|\d*)$/i,
    /\.fam$/i,
  ))
    addFamily(builder, dev, fam, source.cache, "模板技术属性");
  for (const fact of facts)
    geometry(
      builder,
      target,
      fact.path,
      string ? "接线点" : "台阶参数",
      string ? "G" : "stepDimensions",
      fact.value,
      fact.complete,
    );
  return target;
}
async function attachInstance(
  builder,
  reader,
  source,
  tower,
  cbm,
  field,
  target,
) {
  const device = {
    id: tower.id,
    name: tower.name,
    sourcePath: tower.sourcePath,
    entityTypeId: "line:TOWER",
  };
  if (!target.devices.some((d) => d.id === tower.id))
    target.devices.push(device);
  const id = key(tower.id, field, cbm.path, target.id);
  builder.project.entities.push({
    id,
    name: cbm.name,
    level: "instance",
    entityTypeId: target.entityTypeId,
    discipline: "line",
    sourceIds: [cbm.path],
    devices: [device],
  });
  builder.project.relations.push({
    kind: "instance-of",
    from: id,
    to: target.id,
    via: cbm.path,
  });
  builder.locate(cbm.path, cbm.path, { kind: "file" });
  for (const fam of await fileEdges(
    reader,
    builder,
    id,
    cbm.path,
    /^BASEFAMILY(?:POINTER|\d*)$/i,
    /\.fam$/i,
  ))
    addFamily(builder, id, fam, source.cache, "工程属性");
}
export async function addDeliveryObjects(builder, reader, source, model) {
  const seen = new Map(),
    known = new Set();
  for (const o of model.objects) {
    const node = o.sourcePath && source.resolveNode(o.sourcePath);
    if (!node) continue;
    if (
      o.kind === "cross" &&
      (await crossing(builder, reader, source, o, node))
    ) {
      known.add(node.path);
      continue;
    }
    if (o.kind !== "tower") continue;
    const towerDoc = await rawDocument(reader, node.path);
    for (const field of new Set(towerDoc.fields.map((f) => f.keys[0]))) {
      const string = /^STRING\d+\.STRING$/i.test(field);
      if (!string && !/^BASE\d+(?:\.BASE)?$/i.test(field)) continue;
      const binding = declaredField(towerDoc, field);
      if (binding.status !== "resolved") continue;
      const cbm = source.resolveNode(binding.value, node.path);
      if (!cbm) continue;
      const devs = await fileEdges(
        reader,
        builder,
        o.id,
        cbm.path,
        /^OBJECTMODELPOINTER\d*$/i,
        /\.dev$/i,
      );
      if (devs.size !== 1) continue;
      const [dev] = devs;
      const target = await templateFact(
        builder,
        reader,
        source,
        o,
        cbm,
        dev,
        string,
        seen,
      );
      if (target)
        await attachInstance(builder, reader, source, o, cbm, field, target);
    }
  }
  builder.project.unidentifiedEntities =
    builder.project.unidentifiedEntities.filter(
      (e) => !e.sourceIds.some((p) => known.has(p)),
    );
  builder.project.unidentifiedSourceIds =
    builder.project.unidentifiedSourceIds.filter((p) => !known.has(p));
}

import {
  readProjectSources,
  projectPowerlineSources,
  parseFamPhysicalRecords,
  parseLineMod,
} from "@gim/powerline-core";
import { EvidenceBuilder } from "./snapshot.js";

function addFamily(builder, entityId, path, cache, section) {
  const raw = cache.getText(path);
  const rows =
    raw == null
      ? []
      : parseFamPhysicalRecords(raw).filter((row) => row.kind === "property");
  const complete =
    raw != null &&
    raw.trim() !== "" &&
    rows.every((r) => r.segments.length >= 2 && r.segments[0].trim());
  const scope = builder.scope(
    path,
    path,
    section,
    raw == null ? "failed" : "complete",
    complete ? "ok" : "partial",
    entityId,
  );
  if (!complete)
    builder.diagnostic("fam-incomplete", "FAM 属性区段读取不完整", scope);
  for (const row of rows) {
    if (row.segments.length < 2) continue;
    const [label, machine, ...values] = row.segments;
    const key = values.length ? machine.trim() : label.trim();
    const value = values.length ? values.join("=") : machine;
    const locationId = builder.locate(path, path, {
      kind: "record",
      field: key,
      line: row.sourceLine,
      section: row.section,
    });
    builder.project.attributes.push({
      entityId,
      scopeId: scope.scopeId,
      locationId,
      keys: [label.trim(), key],
      raw: value,
      rawLine: row.rawLine,
      section,
    });
  }
}

function addTopology(builder, entityId, path, cache) {
  const text = cache.getText(path);
  let mod;
  try {
    mod = parseLineMod(text ?? "", path);
  } catch {
    const scope = builder.scope(
      path,
      path,
      "P/R",
      text == null ? "failed" : "complete",
      "unsupported",
      entityId,
    );
    builder.diagnostic("mod-unsupported", "无法解析参数化杆塔记录", scope);
    return;
  }
  if (!mod.records.bodySections) return;
  const rawPointCount = text
    .split(/\r?\n/)
    .filter((line) => /^\s*P\s*,/i.test(line)).length;
  const allPointsRead =
    rawPointCount ===
    mod.records.bodySections.reduce(
      (count, section) => count + section.points.length,
      0,
    );
  for (const [index, section] of mod.records.bodySections.entries()) {
    const complete =
      allPointsRead && section.points.every((p) => Number.isSafeInteger(p.id));
    const scope = builder.scope(
      path,
      path,
      "P/R:" + index,
      "complete",
      complete ? "ok" : "partial",
      entityId,
    );
    const counts = new Map();
    for (const p of section.points)
      counts.set(p.id, (counts.get(p.id) ?? 0) + 1);
    for (const [ordinal, r] of section.rods.entries()) {
      const locationId = builder.locate(path, path, {
        kind: "mod",
        format: "line-mod",
        sectionIndex: index,
        recordType: "R",
        recordOrdinal: ordinal,
      });
      builder.project.representations.push({
        entityId,
        key: "R",
        scopeId: scope.scopeId,
        locationId,
        recordAddress: [path, index, "R", ordinal],
        value: [counts.get(r.id1) ?? 0, counts.get(r.id2) ?? 0],
        complete: complete && Number.isFinite(r.id1) && Number.isFinite(r.id2),
      });
    }
  }
}

async function fileEdges(
  reader,
  builder,
  entityId,
  path,
  keyPattern,
  pathPattern,
) {
  const doc = await reader.readDocument(path),
    out = new Set();
  const scope = builder.scope(
    path,
    path,
    "references",
    "complete",
    "ok",
    entityId,
  );
  for (const field of doc.fields) {
    const key = field.keys[0];
    if (!keyPattern.test(key) || !pathPattern.test(field.value)) continue;
    const candidates = reader.entryIndex.candidates(field.value, path);
    builder.reference(
      path,
      path,
      key,
      field.value,
      candidates,
      field.line,
      scope,
    );
    if (candidates.length === 1) out.add(candidates[0]);
  }
  return out;
}
async function collectTemplate(builder, reader, source, id, entity) {
  const families = await fileEdges(
    reader,
    builder,
    id,
    id,
    /^BASEFAMILY(?:POINTER|\d*)$/i,
    /\.fam$/i,
  );
  for (const path of families)
    addFamily(builder, id, path, source.cache, "模板技术属性");
  const shapes = await fileEdges(
    reader,
    builder,
    id,
    id,
    /^SOLIDMODEL\d*$/i,
    /\.(?:mod|phm)$/i,
  );
  const seen = new Set();
  async function shape(path) {
    if (seen.has(path)) return;
    seen.add(path);
    if (/\.mod$/i.test(path))
      addTopology(builder, entity.id, path, source.cache);
    else
      for (const dest of await fileEdges(
        reader,
        builder,
        id,
        path,
        /^(?:SOLIDMODEL|OBJECTMODELPOINTER)\d*$/i,
        /\.(?:mod|phm)$/i,
      ))
        await shape(dest);
  }
  for (const path of shapes) await shape(path);
}

async function addTemplate(builder, reader, source, id, node, object, seen) {
  let template = seen.get(id);
  if (!template) {
    template = {
      id,
      level: "template",
      name: node.name,
      discipline: "line",
      entityTypeId: "line:TOWER",
      sourceIds: [id],
      devices: [],
    };
    seen.set(id, template);
    builder.project.entities.push(template);
    await collectTemplate(builder, reader, source, id, template);
  }
  if (!template.devices.some((d) => d.id === object.id))
    template.devices.push({
      id: object.id,
      sourcePath: object.sourcePath,
      name: object.name,
      entityTypeId: "line:TOWER",
    });
  builder.project.relations.push({
    kind: "instance-of",
    from: object.id,
    to: id,
  });
}

export async function lineEvidence(reader, project, options = {}) {
  const b = new EvidenceBuilder(project),
    files = [];
  for (const path of reader.paths) {
    options.signal?.throwIfAborted();
    if (!/\.(cbm|fam|phm|dev|mod|wire)$/i.test(path)) continue;
    try {
      files.push({ path, text: await reader.readText(path) });
    } catch (error) {
      b.diagnostic(
        "source-read",
        error.message,
        b.scope(path, path, "source", "failed", "not-run"),
      );
    }
  }
  const source = readProjectSources(files);
  const model = projectPowerlineSources(source, {
    id: project.input.sha256,
    name: project.input.path,
    sha256: project.input.sha256,
    size: project.input.size,
  });
  const templates = new Map();
  for (const object of model.objects) {
    const node = object.sourcePath && source.resolveNode(object.sourcePath);
    if (!node) continue;
    const entityTypeId = object.kind === "tower" ? "line:TOWER" : null;
    if (!entityTypeId) {
      project.unidentifiedSourceIds.push(object.sourcePath);
      continue;
    }
    const { id, name, sourcePath } = object;
    project.entities.push({
      id,
      name,
      discipline: "line",
      level: "instance",
      entityTypeId,
      sourceIds: [sourcePath],
      devices: [{ id, name, entityTypeId, sourcePath }],
    });
    b.locate(sourcePath, sourcePath, { kind: "line", objectId: id });
    for (const path of node.refs.famFiles)
      addFamily(b, id, path, source.cache, "工程属性");
    const linked = new Set();
    for (const [field, raw] of Object.entries(node.rawProps)) {
      if (!/^TOWER\d+$/i.test(field)) continue;
      const candidates = reader.entryIndex.candidates(raw, sourcePath);
      const scope = b.scope(
        sourcePath,
        sourcePath,
        "references",
        "complete",
        "ok",
        id,
      );
      b.reference(
        sourcePath,
        sourcePath,
        field,
        raw,
        candidates,
        undefined,
        scope,
      );
      if (candidates.length === 1) linked.add(candidates[0]);
    }
    for (const path of linked) {
      const templateNode = source.resolveNode(path);
      if (!templateNode) continue;
      const instanceFamilies = await fileEdges(
        reader,
        b,
        id,
        path,
        /^BASEFAMILY(?:POINTER|\d*)$/i,
        /\.fam$/i,
      );
      for (const fam of instanceFamilies)
        addFamily(b, id, fam, source.cache, "工程属性");
      const devs = await fileEdges(
        reader,
        b,
        id,
        path,
        /^OBJECTMODELPOINTER\d*$/i,
        /\.dev$/i,
      );
      for (const dev of devs)
        await addTemplate(
          b,
          reader,
          source,
          dev,
          templateNode,
          object,
          templates,
        );
    }
  }
  for (const finding of model.findings)
    b.diagnostic(
      finding.code,
      finding.message,
      undefined,
      finding.source
        ? [b.locate(finding.source, finding.source, { kind: "file" })]
        : [],
    );
  return project;
}

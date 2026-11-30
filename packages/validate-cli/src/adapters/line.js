import { lineHierarchy } from "./modelHierarchy.js";
import { towerSections } from "./modEvidence.js";
import { addDeliveryObjects } from "./lineDelivery.js";
import { addWireAttributes } from "./lineWireAttributes.js";
import { addPhysicalTemplates } from "./linePhysicalTemplates.js";
import { addFamily, fileEdges } from "./lineEvidenceSources.js";
import { readProjectSources, identifyLineSources } from "@gim/powerline-core";
import { EvidenceBuilder } from "./snapshot.js";

function addTopology(builder, entityId, path, cache) {
  const text = cache.getText(path);
  const groups = towerSections(text);
  if (!groups) {
    if (
      text &&
      !/^\s*HNum\s*,/im.test(text) &&
      /^\s*(?:\w+\s*=|Bolt\s*$)/im.test(text)
    )
      return;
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
  for (const [index, { counts, complete, rods }] of groups.entries()) {
    const scope = builder.scope(
      path,
      path,
      "P/R:" + index,
      "complete",
      complete ? "ok" : "partial",
      entityId,
    );
    for (const [ordinal, raw] of rods.entries())
      addRod(
        builder,
        entityId,
        path,
        index,
        ordinal,
        raw,
        scope,
        counts,
        complete,
      );
  }
}

function addRod(
  builder,
  entityId,
  path,
  index,
  ordinal,
  raw,
  scope,
  counts,
  complete,
) {
  const [, first = "", second = ""] = raw.line.split(",", 3);
  const tokens = [first.trim(), second.trim()];
  const valid = tokens.every(
    (token) => /^\d+$/.test(token) && Number.isSafeInteger(Number(token)),
  );
  const locationId = builder.locate(path, path, {
    kind: "mod",
    format: "line-mod",
    sectionIndex: index,
    recordType: "R",
    recordOrdinal: ordinal,
    line: raw.lineNumber,
  });
  builder.project.representations.push({
    entityId,
    key: "R",
    scopeId: scope.scopeId,
    locationId,
    recordAddress: [path, index, "R", ordinal],
    value: valid
      ? tokens.map((token) => counts.get(Number(token)) ?? 0)
      : { invalidEndpoints: tokens },
    raw: raw.line,
    complete,
  });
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
  const graph = readProjectSources(files);
  const model = identifyLineProject(graph, project);
  const texts = new Map(files.map((file) => [file.path, file.text]));
  const source = {
    nodes: graph.nodes,
    resolveNode: graph.resolveNode,
    cache: { getText: (path) => texts.get(path) },
  };
  const templates = new Map();
  for (const object of model.objects) {
    const node = object.sourcePath && source.resolveNode(object.sourcePath);
    if (!node) continue;
    const entityTypeId = object.kind === "tower" ? "line:TOWER" : null;
    if (!entityTypeId) {
      unidentifiedCrossing(object, project, b);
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
    for (const path of await fileEdges(
      reader,
      b,
      id,
      sourcePath,
      /^BASEFAMILY(?:POINTER|\d*)$/i,
      /\.fam$/i,
    ))
      addFamily(b, id, path, source.cache, "工程属性");
    const linked = await fileEdges(
      reader,
      b,
      id,
      sourcePath,
      /^TOWER\d+$/i,
      /.+/,
    );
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
  for (const finding of graph.findings)
    b.diagnostic(
      finding.code,
      finding.message,
      undefined,
      finding.source
        ? [b.locate(finding.source, finding.source, { kind: "file" })]
        : [],
    );
  await addDeliveryObjects(b, reader, source, model);
  await addWireAttributes(b, reader, source, model);
  if (
    !options.filters?.dimensions?.length ||
    options.filters.dimensions.includes("attribute")
  )
    await addPhysicalTemplates(b, reader, source, options.signal);
  return project;
}

function unidentifiedCrossing(object, project, b) {
  if (object.kind === "cross") {
    project.unidentifiedSourceIds.push(object.sourcePath);
    project.unidentifiedEntities.push({
      id: object.id,
      name: object.name,
      entityTypeId: null,
      discipline: "line",
      level: "instance",
      sourceIds: [object.sourcePath],
      devices: [],
      identityReason: "交叉跨越类型未确认",
    });
    b.locate(object.sourcePath, object.sourcePath, {
      kind: "line",
      objectId: object.id,
    });
  }
}

function identifyLineProject(graph, project) {
  project.modelHierarchy = lineHierarchy(graph);
  return identifyLineSources(graph);
}

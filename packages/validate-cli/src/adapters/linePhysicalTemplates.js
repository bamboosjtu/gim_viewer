import { declaredField, rawDocument } from "../readers/declarations.js";
import { lineTemplateTypes } from "@gim/validate-core";
import { addFamily, fileEdges } from "./lineEvidenceSources.js";
import { key } from "./snapshot.js";

const supported = new Set(lineTemplateTypes);

// Physical template attributes come from DEV.BASEFAMILY. Only visit models
// reachable by a unique physical reference from the project.
function linkedModels(doc, reader, fields, builder, unknown) {
  const paths = new Set();
  const declarations = new Map();
  for (const field of doc.fields) {
    const name = field.keys[0]?.toUpperCase();
    if (!fields.test(name)) continue;
    const slot = declarations.get(name) ?? new Map();
    slot.set(field.value.trim(), field.line);
    declarations.set(name, slot);
  }
  for (const [name, slot] of declarations) {
    const devs = [...slot].filter(([value]) => /\.dev$/i.test(value));
    if (!devs.length) continue;
    const targets = new Set();
    for (const [value] of devs)
      for (const target of reader.entryIndex.candidates(value, doc.path))
        targets.add(target);
    if (slot.size === 1 && targets.size === 1) {
      paths.add([...targets][0]);
      continue;
    }
    unknown.add(doc.path);
    const scope = builder.scope(
      doc.path,
      doc.path,
      "DEV 引用:" + name,
      "complete",
      "partial",
    );
    const origins = devs.map(([, line]) =>
      builder.locate(doc.path, doc.path, {
        kind: "record",
        field: name,
        ...(line == null ? {} : { line }),
      }),
    );
    const candidates = [...targets].map((path) =>
      builder.locate(path, path, { kind: "file" }),
    );
    builder.diagnostic(
      "line-template-reference",
      "物理模型引用缺失或存在歧义",
      scope,
      [...origins, ...candidates],
    );
  }
  return paths;
}

export async function addPhysicalTemplates(builder, reader, source, signal) {
  const pending = new Set();
  const unknown = new Set(builder.project.unidentifiedSourceIds);
  for (const node of source.nodes) {
    signal?.throwIfAborted();
    const doc = await rawDocument(reader, node.path);
    for (const path of linkedModels(
      doc,
      reader,
      /^OBJECTMODELPOINTER\d*$/,
      builder,
      unknown,
    ))
      pending.add(path);
  }
  const known = new Set(
    builder.project.entities
      .filter((e) => e.level === "template")
      .flatMap((e) => e.sourceIds),
  );
  // Set iteration visits appended paths and inspects each document only once, including cycles.
  for (const path of pending) {
    signal?.throwIfAborted();
    if (source.cache.getText(path) == null) {
      unknown.add(path);
      continue;
    }
    const doc = await rawDocument(reader, path);
    for (const child of linkedModels(
      doc,
      reader,
      /^SOLIDMODEL\d*$/,
      builder,
      unknown,
    ))
      pending.add(child);
    const declaration = declaredField(doc, "DEVICETYPE");
    if (
      declaration.status === "ambiguous" ||
      (declaration.status === "resolved" &&
        !supported.has(declaration.value.trim().toUpperCase()) &&
        !known.has(path))
    ) {
      collectUnidentifiedTemplate(builder, path);
      unknown.add(path);
      continue;
    }
    const type = declaration.value.trim().toUpperCase();
    if (
      known.has(path) ||
      declaration.status !== "resolved" ||
      !supported.has(type)
    )
      continue;
    const entityTypeId = "line:" + type;
    const id = key(entityTypeId, path);
    builder.project.entities.push({
      id,
      entityTypeId,
      name: path,
      discipline: "line",
      level: "template",
      sourceIds: [path],
      devices: [],
    });
    builder.locate(path, path, { kind: "file" });
    for (const fam of await fileEdges(
      reader,
      builder,
      id,
      path,
      /^BASEFAMILY(?:POINTER|\d*)$/i,
      /\.fam$/i,
    ))
      addFamily(builder, id, fam, source.cache, "模板技术属性");
  }
  builder.project.unidentifiedSourceIds = [...unknown];
}

function collectUnidentifiedTemplate(builder, path) {
  builder.project.unidentifiedEntities.push({
    id: key("template", path),
    name: null,
    level: "template",
    discipline: "line",
    entityTypeId: null,
    sourceIds: [path],
    devices: [],
    identityReason: "物理模板的设备类型存在冲突或未识别",
  });
  builder.locate(path, path, { kind: "file" });
}

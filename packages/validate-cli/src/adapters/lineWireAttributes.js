import { declaredField, rawDocument } from "../readers/declarations.js";
import { addFamily, fileEdges } from "./lineEvidenceSources.js";
import { key } from "./snapshot.js";

const accessoryTypes = new Set(["SPACER", "DAMPER"]);
const conductorTypes = new Set(["CONDUCTOR", "GROUNDWIRE", "OPGW", "ADSS"]);
const baseFamily = /^BASEFAMILY(?:POINTER|\d*)$/i;

function declaration(doc, field) {
  const fact = declaredField(doc, field);
  if (fact.status === "ambiguous") return null;
  return fact.value.trim().toUpperCase();
}

async function wireGroupTypes(reader, source) {
  const byChild = new Map(),
    accessories = [];
  for (const node of source.nodes) {
    if (
      node.entityName.toUpperCase() !== "F4SYSTEM" ||
      node.rawProps.GROUPTYPE?.toUpperCase() !== "WIRE"
    )
      continue;
    const group = await rawDocument(reader, node.path);
    if (declaration(group, "GROUPTYPE") !== "WIRE") continue;
    const declared = declaration(group, "WIRETYPE");
    for (const child of node.children) {
      if (child.entityName.toUpperCase() === "WIRE_DEVICE")
        accessories.push({ parent: node.path, child });
      if (child.entityName.toUpperCase() !== "WIRE") continue;
      const values = byChild.get(child.path) ?? new Set();
      if (declared === null || declared) values.add(declared);
      byChild.set(child.path, values);
    }
  }
  return { byChild, accessories };
}

async function wireType(reader, wire, devPath, groupTypes) {
  const cbm = await rawDocument(reader, wire.sourcePath);
  const local = declaration(cbm, "WIRETYPE");
  const dev = devPath && (await rawDocument(reader, devPath));
  const type = dev ? declaration(dev, "DEVICETYPE") : "";
  const values = new Set(groupTypes.get(wire.sourcePath) ?? []);
  if (local === null || local) values.add(local);
  // A generic WIRE takes its conductor role from the referenced F4 group.
  if (type !== "" && type !== "WIRE") values.add(type);
  if (values.size !== 1) return undefined;
  const [recognized] = values;
  return conductorTypes.has(recognized) ? "line:" + recognized : undefined;
}

async function addAsset(
  builder,
  reader,
  source,
  templates,
  device,
  devPath,
  address,
) {
  const { id, entityTypeId, sourcePath: path } = device;
  builder.project.entities.push({
    ...device,
    discipline: "line",
    level: "instance",
    sourceIds: [path],
    devices: [device],
  });
  builder.locate(path, path, address);
  for (const fam of await fileEdges(
    reader,
    builder,
    id,
    path,
    baseFamily,
    /\.fam$/i,
  ))
    addFamily(builder, id, fam, source.cache, "工程属性");
  if (!devPath) return;
  const templateId = key(entityTypeId, devPath);
  let template = templates.get(templateId);
  if (!template) {
    template = {
      id: templateId,
      name: devPath,
      entityTypeId,
      discipline: "line",
      level: "template",
      sourceIds: [devPath],
      devices: [],
    };
    templates.set(templateId, template);
    builder.project.entities.push(template);
    for (const fam of await fileEdges(
      reader,
      builder,
      templateId,
      devPath,
      baseFamily,
      /\.fam$/i,
    ))
      addFamily(builder, templateId, fam, source.cache, "模板技术属性");
  }
  template.devices.push(device);
  builder.project.relations.push({
    kind: "instance-of",
    from: id,
    to: templateId,
    via: path,
  });
}

async function assetModel(builder, reader, id, path) {
  const models = await fileEdges(
    reader,
    builder,
    id,
    path,
    /^OBJECTMODELPOINTER$/i,
    /\.dev$/i,
  );
  const cbm = await rawDocument(reader, path);
  if (
    declaredField(cbm, "OBJECTMODELPOINTER").status === "ambiguous" ||
    models.size > 1
  )
    return null;
  return [...models][0];
}

export async function addWireAttributes(builder, reader, source, model) {
  const { byChild, accessories } = await wireGroupTypes(reader, source);
  const templates = new Map();
  for (const wire of model.rawWires) {
    const path = wire.sourcePath;
    const devPath = await assetModel(builder, reader, wire.id, path);
    const entityTypeId =
      devPath !== null && (await wireType(reader, wire, devPath, byChild));
    if (!entityTypeId) {
      builder.project.unidentifiedEntities.push({
        id: wire.id,
        name: wire.name,
        level: "instance",
        discipline: "line",
        entityTypeId: null,
        sourceIds: [path],
        devices: [],
        identityReason: "导线类型未确认",
      });
      builder.locate(path, path, { kind: "line", objectId: wire.id });
      builder.project.unidentifiedSourceIds.push(path);
      continue;
    }
    await addAsset(
      builder,
      reader,
      source,
      templates,
      { id: wire.id, name: wire.id, sourcePath: path, entityTypeId },
      devPath,
      { kind: "line", objectId: wire.id },
    );
  }
  const seen = new Set();
  for (const { parent, child } of accessories) {
    const id = key("wire-device", parent, child.path);
    if (seen.has(id)) continue;
    seen.add(id);
    const devPath = await assetModel(builder, reader, id, child.path);
    const type =
      devPath && declaration(await rawDocument(reader, devPath), "DEVICETYPE");
    if (!accessoryTypes.has(type)) {
      builder.project.unidentifiedEntities.push({
        id,
        name: child.name,
        level: "instance",
        discipline: "line",
        entityTypeId: null,
        sourceIds: [child.path],
        devices: [],
        identityReason: "挂件类型未确认",
      });
      builder.locate(child.path, child.path, { kind: "file" });
      builder.project.unidentifiedSourceIds.push(child.path);
      continue;
    }
    await addAsset(
      builder,
      reader,
      source,
      templates,
      {
        id,
        name: child.name,
        entityTypeId: "line:" + type,
        sourcePath: child.path,
      },
      devPath,
      { kind: "file" },
    );
  }
}

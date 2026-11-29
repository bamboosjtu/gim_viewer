import { sourceScalar } from "@gim/gim-sdk/source";
import { addFamily, fileEdges } from "./lineEvidenceSources.js";
import { key } from "./snapshot.js";

const conductorTypes = new Set(["CONDUCTOR", "GROUNDWIRE", "OPGW", "ADSS"]);
const baseFamily = /^BASEFAMILY(?:POINTER|\d*)$/i;

function declaration(doc, field) {
  const fact = sourceScalar(doc, field);
  if (fact.status === "ambiguous") return null;
  return fact.value.trim().toUpperCase();
}

async function wireGroupTypes(reader, source) {
  const byChild = new Map();
  for (const node of source.nodes) {
    if (
      node.entityName.toUpperCase() !== "F4SYSTEM" ||
      node.rawProps.GROUPTYPE?.toUpperCase() !== "WIRE"
    )
      continue;
    const group = await reader.readDocument(node.path);
    const declared = declaration(group, "WIRETYPE");
    for (const child of node.children) {
      if (child.entityName.toUpperCase() !== "WIRE") continue;
      const values = byChild.get(child.path) ?? new Set();
      if (declared === null || declared) values.add(declared);
      byChild.set(child.path, values);
    }
  }
  return byChild;
}

async function wireType(reader, wire, devPath, groupTypes) {
  const cbm = await reader.readDocument(wire.sourcePath);
  const local = declaration(cbm, "WIRETYPE");
  const dev = devPath && (await reader.readDocument(devPath));
  const type = dev ? declaration(dev, "DEVICETYPE") : "";
  const values = new Set(groupTypes.get(wire.sourcePath) ?? []);
  if (local === null || local) values.add(local);
  // A.29 allows the generic WIRE model. The role is then supplied by its F4 group.
  if (type !== "" && type !== "WIRE") values.add(type);
  if (values.size !== 1) return undefined;
  const [recognized] = values;
  return conductorTypes.has(recognized) ? "line:" + recognized : undefined;
}

export async function addWireAttributes(builder, reader, source, model) {
  const groupTypes = await wireGroupTypes(reader, source);
  const templates = new Map();
  for (const wire of model.rawWires) {
    const path = wire.sourcePath;
    const devs = await fileEdges(
      reader,
      builder,
      wire.id,
      path,
      /^OBJECTMODELPOINTER$/i,
      /\.dev$/i,
    );
    const [devPath] = devs;
    const entityTypeId =
      devs.size <= 1 && (await wireType(reader, wire, devPath, groupTypes));
    if (!entityTypeId) {
      builder.project.unidentifiedSourceIds.push(path);
      continue;
    }
    const device = {
      id: wire.id,
      name: wire.id,
      entityTypeId,
      sourcePath: path,
    };
    builder.project.entities.push({
      ...device,
      discipline: "line",
      level: "instance",
      sourceIds: [path],
      devices: [device],
    });
    builder.locate(path, path, { kind: "line", objectId: wire.id });
    for (const fam of await fileEdges(
      reader,
      builder,
      wire.id,
      path,
      baseFamily,
      /\.fam$/i,
    ))
      addFamily(builder, wire.id, fam, source.cache, "工程属性");
    if (!devPath) continue;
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
      from: wire.id,
      to: templateId,
      via: path,
    });
  }
}

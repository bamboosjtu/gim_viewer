import { substationHierarchy } from "./modelHierarchy.js";
import { readFamily, recordFamily } from "./familyEvidence.js";
import {
  collectEngineeringSources,
  extractEngineeringSourceGraph,
} from "@gim/gim-sdk/source";
import { normalizeEngineeringSources } from "@gim/gim-sdk/source-adapter";
import { collectIfcModels, bindIfcEvidence } from "./ifc/adapter.js";
import { resolveIfcReferences } from "./ifc/references.js";
import { EvidenceBuilder } from "./snapshot.js";

export async function findRoot(reader) {
  const projects = reader.entryIndex.basenameCandidates("project.cbm");
  if (projects.length === 1) return projects[0];
  if (projects.length) throw new Error("Ambiguous project.cbm");
  const devices = [];
  for (const path of reader.paths.filter((p) => /\.cbm$/i.test(p))) {
    const doc = await reader.readDocument(path);
    if (
      doc.fields.some(
        (f) =>
          f.keys.includes("ENTITYNAME") &&
          f.value.trim().toLowerCase() === "device",
      )
    )
      devices.push(path);
  }
  if (devices.length !== 1)
    throw new Error("Expected one standalone Device CBM");
  return devices[0];
}

export async function substationEvidence(reader, project, options = {}) {
  const b = new EvidenceBuilder(project);
  const graph = await extractEngineeringSourceGraph(reader, {
    rootPath: await findRoot(reader),
    signal: options.signal,
  });
  const ifc = await collectIfcModels(reader, graph.ifcPaths, b, options);
  const ifcReferences = resolveIfcReferences(graph, ifc.models);
  const semanticGraph = {
    ...graph,
    references: graph.references.map((ref) => {
      const resolved = ifcReferences.get(ref);
      return resolved?.status === "resolved" && resolved.candidates[0].object
        ? { ...ref, status: "resolved", target: resolved.candidates[0].path }
        : ref;
    }),
  };
  const originals = collectEngineeringSources(
    semanticGraph,
    ifc.objects,
    ifc.models,
    ifc.nodes,
  );
  const semantic = normalizeEngineeringSources(project.input.sha256, originals);
  const owners = new Map(
    semantic.memberships.map((m) => [m.sourceId, m.ownerId]),
  );
  addEntities(project, semantic);
  project.modelHierarchy = substationHierarchy(originals);
  await addRecords(reader, b, project, graph, originals, owners);
  addReferences(b, graph, owners, ifcReferences);
  await bindIfcEvidence(reader, b, ifc.models, owners, options);
  project.unidentifiedSourceIds = [...new Set(project.unidentifiedSourceIds)];
  return project;
}

// These standard catalog types explicitly distinguish AC/DC equipment.
const electricalSystem = new Map([
  ...[
    "acporcelaincircuitbreaker",
    "actankbreaker",
    "acisolatingswitch",
    "acgroundswitch",
    "lightningarrester",
    "acpillarinsulator",
    "acwallbushing",
  ].map((type) => ["equipment:" + type, false]),
  ...[
    "voltagemeasuringdevice",
    "dcbypassswitch",
    "dcconversionswitch",
    "dcisolatingswitch",
    "dcgroundswitch",
    "dccouplingcapacitor",
    "dcarrester",
    "filterarrester",
    "dcpillarinsulator",
    "dcwallbushing",
  ].map((type) => ["equipment:" + type, true]),
]);

function equipmentPartClass(member, parent, bySource) {
  const meaning = member.interpretation;
  const direct = bySource.get(member.parentPartId);
  if (
    meaning.meaning !== "part" ||
    meaning.membershipStatus !== "confirmed" ||
    member.compositionCandidates?.length ||
    direct?.ownerId !== parent.id ||
    direct?.interpretation.standardClass?.status !== "confirmed" ||
    direct.interpretation.standardClass.id !== parent.entityTypeId
  )
    return undefined;
  const child = meaning.standardClass;
  return child?.status === "confirmed" && child.id.startsWith("equipment:")
    ? child.id
    : undefined;
}

function addEntities(project, semantic) {
  for (const ent of semantic.entities) {
    const entityTypeId =
      ent.standardClass?.status === "confirmed" ? ent.standardClass.id : null;
    const device = { id: ent.id, name: ent.name, entityTypeId };
    if (electricalSystem.has(entityTypeId))
      project.context.objectContexts.push({
        targetId: ent.id,
        origin: "standard-class:" + entityTypeId,
        conditions: { dcEquipment: electricalSystem.get(entityTypeId) },
      });
    const candidate = {
      ...device,
      level: "instance",
      discipline: "substation",
      sourceIds: ent.sourceIds,
      devices: entityTypeId?.startsWith("equipment:") ? [device] : [],
      displayTypeName: ent.standardClass?.label,
    };
    if (entityTypeId) project.entities.push(candidate);
    else {
      project.unidentifiedEntities.push({
        ...candidate,
        identityReason: "实体没有唯一确认的标准分类",
        identityCandidates: ent.standardClass ? [ent.standardClass] : [],
      });
      project.unidentifiedSourceIds.push(...ent.sourceIds);
    }
  }
  const known = new Map(
    [...project.entities, ...project.unidentifiedEntities].map((entity) => [
      entity.id,
      entity,
    ]),
  );
  const bySource = new Map(
    semantic.memberships.map((member) => [member.sourceId, member]),
  );
  for (const member of semantic.memberships) {
    const part = member.interpretation.componentType;
    const parent = known.get(member.ownerId);
    if (!parent) continue;
    const entityTypeId =
      part?.status === "confirmed" && part.id
        ? "component:" + part.id
        : equipmentPartClass(member, parent, bySource);
    if (!entityTypeId) continue;
    project.entities.push({
      id: member.sourceId,
      level: "component",
      entityTypeId,
      name: member.interpretation.sourceName,
      discipline: "substation",
      sourceIds: [member.sourceId],
      devices: parent.devices,
    });
    project.relations.push({
      kind: "component-of",
      from: member.sourceId,
      to: parent.id,
    });
  }
}
async function addRecords(reader, b, project, graph, originals, owners) {
  const components = new Set(
    project.entities.filter((e) => e.level === "component").map((e) => e.id),
  );
  for (const r of [
    ...graph.records,
    ...(graph.attributeRecords ?? []),
    ...originals.ifcRecords,
  ]) {
    const owner = components.has(r.id) ? r.id : owners.get(r.id);
    if (!owner) project.unidentifiedSourceIds.push(r.id);
    const locationId = b.locate(
      r.id,
      r.ifcOccurrence ? r.sources[0] : r.source,
      r.ifcOccurrence
        ? { kind: "ifc", ...r.ifcOccurrence }
        : r.devOccurrence
          ? { kind: "dev", ...r.devOccurrence }
          : { kind: "file" },
    );
    if (r.devOccurrence || r.ifcOccurrence) {
      project.representations.push({
        entityId: owner,
        key: "source-occurrence",
        locationId,
        sourceId: r.id,
        address: r.devOccurrence ?? r.ifcOccurrence,
        availability: "not-requested",
      });
    }
  }
  const families = new Map();
  for (const { sourceId, path } of graph.familyAssignments ?? []) {
    const owner = components.has(sourceId) ? sourceId : owners.get(sourceId);
    if (!families.has(path)) {
      let parsed;
      try {
        parsed = readFamily(await reader.readText(path), true);
      } catch {
        /* record read failure on this source */
      }
      families.set(path, parsed);
    }
    const sections = families.get(path);
    if (!sections?.size)
      recordFamily(b, owner, path, sourceId, "FAM", [], !!sections, false);
    else
      for (const [section, group] of sections)
        recordFamily(
          b,
          owner,
          path,
          sourceId,
          section,
          [group],
          true,
          group.complete,
        );
  }
}
function addReferences(b, graph, owners, ifcReferences) {
  const byPath = new Map(),
    cbms = new Map(graph.cbmOccurrences.map((x) => [x.id, x.documentPath]));
  for (const row of [...graph.records, ...(graph.attributeRecords ?? [])]) {
    const owner = owners.get(row.id);
    if (!owner) continue;
    for (const path of [
      row.source,
      cbms.get(row.devOccurrence?.cbmOccurrenceId),
    ]) {
      if (!path) continue;
      const set = byPath.get(path) ?? new Set();
      set.add(owner);
      byPath.set(path, set);
    }
  }
  for (const ref of graph.references) {
    if (!ref.owner) continue;
    const scope = b.scope(ref.owner, ref.owner, "references", "complete", "ok");
    scope.entityIds = [...(byPath.get(ref.owner) ?? [])];
    b.reference(
      ref.owner,
      ref.owner,
      ref.field,
      ref.value,
      ref.candidates,
      ref.lines?.[0],
      scope,
      ifcReferences.get(ref),
    );
  }
  for (const issue of graph.diagnostics) {
    const scope = b.scope(
      issue.source,
      issue.source,
      "source",
      issue.kind === "read-failed" ? "failed" : "complete",
      "partial",
    );
    b.diagnostic(issue.kind, issue.field ?? issue.kind, scope, [
      b.locate(issue.source, issue.source, {
        kind: "record",
        line: issue.lines?.[0],
      }),
    ]);
  }
}

import {
  normalizeEngineeringSources,
  engineeringInventory,
} from "@gim/gim-sdk/source-adapter";
import {
  collectEngineeringSources,
  extractEngineeringSourceGraph,
} from "@gim/gim-sdk/source";
import {
  buildLineGimGraphFromTexts,
  createLineParserCache,
  parseLineAttributesFromCache,
} from "@gim/powerline-core";
import {
  extractLineMapData,
  lineInventory,
  identifyMapCrossings,
} from "@gim/powerline-core/lineMapData.js";
import { substationHierarchy, lineHierarchy } from "./modelHierarchy.js";
import { findRoot } from "./substation.js";
import { collectIfcModels, bindIfcEvidence } from "./ifc/adapter.js";
import { EvidenceBuilder } from "./snapshot.js";
import { readFamily, recordFamily } from "./familyEvidence.js";

function attributeIndex(rows, column) {
  const result = new Map();
  for (const r of rows) {
    const groups = result.get(r[column]) ?? new Map();
    const values = groups.get(r.prop_key) ?? [];
    values.push(r);
    groups.set(r.prop_key, values);
    result.set(r[column], groups);
  }
  return result;
}

async function offlineLine(reader) {
  const files = [];
  for (const path of reader.paths) {
    // The graph resolver needs even the unloaded geometry entries in its path index.
    const text = /\.(cbm|dev|fam)$/i.test(path)
      ? await reader.readText(path)
      : "";
    files.push({ path, text });
  }
  const cache = createLineParserCache(files);
  const graph = buildLineGimGraphFromTexts(files, cache);
  if (!graph.root) throw Error("未找到线路工程根节点");
  const { famPayloads: fam, devPayloads: dev } = parseLineAttributesFromCache(
    graph,
    cache,
  );
  const attrs = {
    famBySourcePath: attributeIndex(fam, "source_path"),
    famByFileNameLower: attributeIndex(fam, "file_name_lower"),
    devBySourcePath: attributeIndex(dev, "source_path"),
    devByFileNameLower: attributeIndex(dev, "file_name_lower"),
  };
  const map = extractLineMapData(graph, attrs);
  identifyMapCrossings(map.crosses, attrs);
  return lineInventory(graph, map);
}

async function offlineStation(reader, b, options) {
  const graph = await extractEngineeringSourceGraph(reader, {
    rootPath: await findRoot(reader),
    signal: options.signal,
  });
  const ifc = await collectIfcModels(reader, graph.ifcPaths, b, options);
  const sources = collectEngineeringSources(
    graph,
    ifc.objects,
    ifc.models,
    ifc.nodes,
  );
  return {
    inventory: engineeringInventory(
      normalizeEngineeringSources(reader.input.sha256, sources),
      sources,
    ),
    ifc,
  };
}

function applyInventory(b, inventory, discipline) {
  const p = b.project;
  p.recognitionVersion = inventory.recognitionVersion;
  p.inventoryComplete = inventory.complete;
  p.pending = inventory.pending;
  p.blockedOwners = new Set();
  const owners = new Map(inventory.ownership);
  const ids = new Set();
  for (const e of inventory.entities) {
    if (ids.has(e.id)) throw Error("实体清单标识重复");
    ids.add(e.id);
    p.entities.push({ ...e, discipline, devices: [] });
    if (e.level === "component") owners.set(e.id, e.id);
    if (e.ownerId)
      p.relations.push({ kind: "component-of", from: e.id, to: e.ownerId });
    if (discipline === "line")
      for (const path of e.sourceIds)
        b.locate(path, path, { kind: "line", objectId: e.id });
  }
  for (const id of inventory.blockedSources)
    p.blockedOwners.add(owners.get(id));
  return owners;
}

async function readFamilies(reader, b, inventory, owners, station) {
  const cache = new Map();
  const targets = new Map(b.project.entities.map((e) => [e.id, e]));
  for (const { sourceId, path } of inventory.families) {
    const owner = owners.get(sourceId);
    if (!owner) continue;
    if (!cache.has(path)) {
      let parsed;
      try {
        const text = await reader.readText(path);
        if (typeof text === "string") parsed = readFamily(text, station);
      } catch {
        /* Mark every affected owner below. */
      }
      cache.set(path, parsed);
    }
    const parsed = cache.get(path);
    const groups = [...(parsed?.values() ?? [])];
    const complete = !!parsed && groups.every((group) => group.complete);
    if (!complete) b.project.blockedOwners.add(owner);
    if (station) {
      b.scope(
        sourceId,
        path,
        "FAM",
        parsed ? "complete" : "failed",
        complete ? "ok" : "partial",
        owner,
        { capability: "fam-attributes" },
      );
      for (const [section, group] of parsed ?? [])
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
    } else
      recordFamily(
        b,
        owner,
        path,
        sourceId,
        targets.get(owner)?.entityTypeId?.startsWith("line:annex:")
          ? "地物属性"
          : "工程属性",
        groups,
        !!parsed,
        complete,
      );
  }
}

export async function inventoryEvidence(reader, project, options) {
  const b = new EvidenceBuilder(project);
  const station = project.context.discipline === "substation";
  let inventory = options.inventory,
    ifc;
  if (inventory) {
    if (
      inventory.sha256 !== reader.input.sha256 ||
      inventory.magic !== reader.input.magic
    )
      throw Error("实体清单与源工程身份不匹配");
  } else if (station)
    ({ inventory, ifc } = await offlineStation(reader, b, options));
  else inventory = await offlineLine(reader);
  linkHierarchy(project, b, station, inventory);
  const owners = applyInventory(b, inventory, project.context.discipline);
  await readFamilies(reader, b, inventory, owners, station);
  if (inventory.ifcPaths.length) {
    ifc ??= await collectIfcModels(reader, inventory.ifcPaths, b, options);
    const available = new Set(
      ifc.objects.map((o) => "ifc:" + JSON.stringify([o.modelId, o.expressId])),
    );
    for (const [sid, id] of owners)
      if (sid.startsWith("ifc:") && !available.has(sid))
        project.blockedOwners.add(id);
    await bindIfcEvidence(reader, b, ifc.models, owners, {
      ...options,
      filters: { ...options.filters, dimensions: ["attribute"] },
    });
  }
  return project;
}

function linkHierarchy(project, b, station, inventory) {
  if (inventory.hierarchy) {
    project.modelHierarchy = station
      ? substationHierarchy(inventory.hierarchy)
      : lineHierarchy(inventory.hierarchy);
    if (station) {
      for (const r of inventory.hierarchy.graph.records)
        if (r.devOccurrence)
          b.locate(r.id, r.source, { kind: "dev", ...r.devOccurrence });
      for (const r of inventory.hierarchy.ifcRecords)
        if (r.ifcOccurrence)
          b.locate(r.id, r.sources[0], { kind: "ifc", ...r.ifcOccurrence });
    }
  }
}

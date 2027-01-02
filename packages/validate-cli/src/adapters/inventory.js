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
  parseLineDev,
  parseLineFam,
} from "@gim/powerline-core";
import {
  lineInventoryVersion,
  restoreLineInventoryGraph,
} from "@gim/powerline-core/lineInventoryGraph.js";
import { lineInventory } from "@gim/powerline-core/lineInventory.js";
import { substationHierarchy, lineHierarchy } from "./modelHierarchy.js";
import { collectIfcModels, bindIfcEvidence } from "./ifc/adapter.js";
import { EvidenceBuilder } from "./snapshot.js";
import { readFamily, recordFamily } from "./familyEvidence.js";
import { inspectGeometrySources } from "./geometrySources.js";

async function structureText(reader, path, signal) {
  try {
    return (await reader.readText(path)) ?? "";
  } catch {
    signal?.throwIfAborted();
    // An unreadable declaration produces a local coverage gap. Archive integrity errors still fail the run.
    return "";
  }
}

async function offlineLine(reader, signal, sourceGraph) {
  const files = [];
  for (const path of reader.paths) {
    signal?.throwIfAborted();
    // All paths participate in resolution. Only CBM is needed to build the source graph.
    files.push({
      path,
      text:
        !sourceGraph && /\.cbm$/i.test(path)
          ? await structureText(reader, path, signal)
          : "",
    });
  }
  const cache = createLineParserCache(files);
  const graph = sourceGraph
    ? restoreLineInventoryGraph(
        sourceGraph,
        files.filter((f) => /\.cbm$/i.test(f.path)).map((f) => f.path),
      )
    : buildLineGimGraphFromTexts(files, cache);
  async function readFields(path, parse) {
    const text = await reader.readText(path);
    return typeof text === "string" ? parse(text) : null;
  }
  return lineInventory(
    graph,
    {
      resolve: (ref, owner) => cache.resolveOriginalPath(ref, owner),
      modelFields: (path) => readFields(path, parseLineDev),
      familyFields: (path) => readFields(path, parseLineFam),
      modCode: async (path) => {
        const text = await structureText(reader, path, signal);
        const values = new Set(
          Array.from(text.matchAll(/^\s*CODE\s*=\s*([^\r\n]*)/gim), (m) =>
            m[1].trim(),
          ),
        );
        return values.size === 1 ? [...values][0] : undefined;
      },
    },
    signal,
  );
}

async function findRoot(reader) {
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
  if (discipline === "substation")
    p.assemblyRoots = (inventory.hierarchy?.graph?.records ?? [])
      .filter((record) => record.id === record.devOccurrence?.rootSourceId)
      .map((record) => record.id);
  p.recognitionVersion = inventory.recognitionVersion;
  p.inventoryComplete = inventory.complete;
  p.pending = inventory.pending;
  const owners = new Map(inventory.ownership);
  const ids = new Set();
  for (const e of inventory.entities) {
    if (ids.has(e.id)) throw Error("实体清单标识重复");
    ids.add(e.id);
    p.entities.push({ ...e, discipline, devices: [] });
    if (discipline !== "line" && e.level === "component")
      owners.set(e.id, e.id);
    if (e.level === "component" && e.ownerId)
      p.relations.push({ kind: "component-of", from: e.id, to: e.ownerId });
    if (discipline === "line" && e.level === "instance")
      for (const path of e.sourceIds)
        b.locate(path, path, { kind: "line", objectId: e.id });
  }
  for (const relation of inventory.relations ?? []) p.relations.push(relation);
  if (discipline === "line") {
    p.lineRecognition = inventory.entities
      .filter(
        (e) =>
          e.recognitionStatus ||
          e.crossing?.feature ||
          e.crossing?.kind === "communication",
      )
      .map((e) => ({
        id: e.id,
        level: e.level,
        source: e.sourceIds[0],
        status: e.recognitionStatus ?? e.crossing.status,
        ...(e.declaration ? { ...e.declaration } : {}),
        ...(e.crossing
          ? {
              family: e.crossing.kind,
              familySources: [
                ...new Set(
                  e.crossing.evidence.map((x) => x.source).filter(Boolean),
                ),
              ],
            }
          : {}),
        ...(e.crossing?.feature
          ? {
              feature: e.crossing.feature,
              installation: e.crossing.installation,
            }
          : {}),
      }));
    for (const { sourceIds, field, reason } of inventory.pending) {
      const paths = sourceIds.map((path) =>
        b.locate(path, path, { kind: "record", field }),
      );
      b.diagnostic("line-inventory-incomplete", reason, undefined, paths);
    }
  }
  return owners;
}

async function readFamilies(reader, b, inventory, owners, station, signal) {
  const cache = new Map();
  for (const { entityId, section, sourceId, path } of inventory.families) {
    signal?.throwIfAborted();
    const owner = station ? owners.get(sourceId) : entityId;
    if (!owner) continue;
    if (!cache.has(path)) {
      let parsed;
      try {
        const text = await reader.readText(path);
        if (typeof text === "string") parsed = readFamily(text, station);
      } catch {
        signal?.throwIfAborted();
      }
      cache.set(path, parsed);
    }
    const parsed = cache.get(path);
    const groups = [...(parsed?.values() ?? [])];
    const complete = !!parsed && groups.every((group) => group.complete);
    if (station) {
      if (!complete) {
        b.project.inventoryComplete = false;
        b.project.blockedSources.push(sourceId);
      }
      const scope = b.scope(
        sourceId,
        path,
        "FAM",
        parsed ? "complete" : "failed",
        complete ? "ok" : "partial",
        owner,
        { capability: "fam-attributes" },
      );
      if (!parsed)
        b.diagnostic("fam-incomplete", "FAM 属性来源读取失败", scope);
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
        section,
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
  if (
    inventory &&
    (inventory.sha256 !== reader.input.sha256 ||
      inventory.magic !== reader.input.magic)
  )
    throw Error("实体清单与源工程身份不匹配");
  if (!station) {
    if (
      inventory &&
      (inventory.recognitionVersion !== lineInventoryVersion ||
        !inventory.sourceGraph)
    )
      throw Error("请重新生成线路工程实体清单");
    inventory = await offlineLine(
      reader,
      options.signal,
      inventory?.sourceGraph,
    );
  } else if (!inventory) {
    ({ inventory, ifc } = await offlineStation(reader, b, options));
  }
  linkHierarchy(project, b, station, inventory);
  const owners = applyInventory(b, inventory, project.context.discipline);
  if (station) {
    reportInventoryGaps(b, inventory);
    if (options.inspectGeometry !== false)
      await inspectGeometrySources(
        reader,
        b,
        inventory.hierarchy?.graph.records ?? [],
        options.signal,
      );
  }
  await readFamilies(reader, b, inventory, owners, station, options.signal);
  if (inventory.ifcPaths.length) {
    ifc ??= await collectIfcModels(reader, inventory.ifcPaths, b, options);
    if (
      ifc.models.some(
        (m) => m.parseError || m.objectEnumerationComplete === false,
      )
    )
      project.inventoryComplete = false;
    bindIfcEvidence(b, ifc.models, owners, options.filters?.entityTypes);
  }
  return project;
}

function reportInventoryGaps(b, inventory) {
  b.project.blockedSources = [...(inventory.blockedSources ?? [])];
  const labels = {
    "invalid-count": "引用数量无效",
    "missing-slot": "缺少引用行",
    "invalid-slot": "引用编号或内容异常",
    "missing-reference": "引用文件缺失",
    "ambiguous-reference": "引用不唯一",
    "ambiguous-component": "部件对应多个装配位置",
  };
  for (const {
    path,
    field,
    reason,
    count,
    value,
    candidates,
  } of inventory.gaps ?? []) {
    b.project.inventoryComplete = false;
    const label = labels[reason] ?? "来源不完整";
    const detail = value ? "，" + field + "=" + value : "";
    b.diagnostic(
      reason,
      (count ? label + " × " + count : label) + detail,
      undefined,
      [
        b.locate(path, path, { kind: "record", field }),
        ...(candidates ?? []).map((p) => b.locate(p, p, { kind: "file" })),
      ],
    );
  }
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

import {
  createEntryIndex,
  extractEngineeringSourceGraph,
  materializeEngineeringFamilies,
  collectEngineeringSources,
  ENGINEERING_SOURCE_VERSION,
  type EngineeringSources,
} from "@gim/gim-sdk/source";
import {
  collectSourceGeometryOccurrences,
  sourceGeometryLocations,
  type SourceGeometryOccurrenceCatalog,
} from "@gim/gim-sdk/geometry";
import {
  normalizeEngineeringSources,
  ENGINEERING_RECOGNITION_VERSION,
} from "@gim/gim-sdk/source-adapter";
import type { EngineeringSnapshot } from "@gim/gim-sdk/semantic";
import {
  projectEngineeringNavigation,
  ENGINEERING_CATALOG_VERSION,
  ENGINEERING_NAVIGATION_VERSION,
  ENGINEERING_COMPOSITION_VERSION,
  SOURCE_TREE_TEMPLATE_VERSION,
  INVENTORY_TEMPLATE_VERSION,
  CATALOG_DISPLAY_CONTENT,
  SYSTEM_PURPOSE_CONTENT,
  type EngineeringNavigationData,
} from "@gim/gim-sdk/projection";
import { collectMobileIfc } from "./ifcSources";
import {
  cachedDomain,
  checkModelSignal,
  queryTrees,
  type MobileTree,
} from "./modelQuery";
import { stationInspector } from "./modelStationDetail";
import { stationScenePlan } from "./scenePlan";
import type { MobileModelInput, MobileModel, View } from "./modelTypes";

function publishPhysical(
  input: MobileModelInput,
  ifcPaths: string[],
  catalog: SourceGeometryOccurrenceCatalog,
) {
  checkModelSignal(input.signal);
  input.publishPhysical?.({
    kind: "substation",
    roots: catalog.occurrences,
    matrixLayout: catalog.matrixLayout,
    ifcPaths,
  });
}

async function buildSources(input: MobileModelInput) {
  const paths = input.entries.map((entry) => entry.path);
  const reader = {
    paths,
    entryIndex: createEntryIndex(paths),
    readText: input.readText,
    prefetchDocuments: input.prefetchDocuments,
  };
  const graph = await extractEngineeringSourceGraph(reader, {
    rootPath: input.rootEntry,
    signal: input.signal,
    deferFamilies: true,
  });
  const physical = collectSourceGeometryOccurrences(graph);
  publishPhysical(input, graph.ifcPaths, physical);
  // SDK consumes unique families in first-reference order. Refill only as
  // it reaches the next window, without issuing any extra reads on cache hits.
  const families = [...new Set(graph.familyAssignments?.map((a) => a.path))];
  let next = 0;
  await materializeEngineeringFamilies(graph, (path) => {
    checkModelSignal(input.signal);
    if (input.prefetchDocuments && path === families[next]) {
      next = Math.max(next + 1, input.prefetchDocuments(families, next));
    }
    return input.readText(path);
  });
  checkModelSignal(input.signal);
  const ifc = await collectMobileIfc(
    graph.ifcPaths,
    input.readText,
    input.signal,
    input.readIfcSegments,
  );
  const sources = collectEngineeringSources(
    graph,
    ifc.objects,
    ifc.models,
    ifc.nodes,
    sourceGeometryLocations(physical),
  );
  if (physical.truncated) {
    sources.complete = false;
    sources.incompleteReasons.push("physical-catalog-truncated");
  }
  return { ...sources, physical };
}
type StationSources = EngineeringSources & {
  physical?: SourceGeometryOccurrenceCatalog;
};

function reusable(source: EngineeringSources) {
  return (
    !source.models.some((model) => model.error) &&
    !source.graph.diagnostics.some((d) => d.kind === "read-failed")
  );
}

function navTrees(nav: EngineeringNavigationData) {
  const searchIndex = (
    rows: typeof nav.compositionSearch,
    byEntity: Map<string, string[]>,
  ) =>
    rows.flatMap((hit) =>
      (byEntity.get(hit.key) ?? []).map((key) => ({
        key,
        text: hit.searchText,
      })),
    );
  const trees: Partial<Record<View, MobileTree>> = {
    composition: {
      root: nav.composition.rootKey,
      nodes: nav.composition.nodes,
      search: searchIndex(nav.compositionSearch, nav.composition.rowsByEntity),
    },
    source: {
      root: nav.sourceRoot,
      nodes: nav.sourceNodes,
      search: nav.sourceSearch.map((hit) => ({
        key: hit.key,
        text: (hit.title + "\n" + hit.subtitle).toLowerCase(),
      })),
    },
  };
  if (nav.inventory)
    trees.inventory = {
      root: nav.inventory.rootKey,
      nodes: nav.inventory.nodes,
      search: searchIndex(
        nav.inventorySearch ?? [],
        nav.inventory.rowsByEntity,
      ),
    };
  return trees;
}

export async function buildStation(
  input: MobileModelInput,
): Promise<MobileModel> {
  const sourceKey = [
    input.sourceSha256,
    input.kind,
    input.rootEntry,
    "mobile-source-v1",
    "auto-matrix-v1",
    ENGINEERING_SOURCE_VERSION,
    "ifc-spatial-v1",
  ].join("|");
  let published = false;
  const source = await loadStationSources(
    {
      ...input,
      publishPhysical(plan) {
        published = true;
        input.publishPhysical?.(plan);
      },
    },
    sourceKey,
  );
  const catalog = (source.physical ??= collectSourceGeometryOccurrences(
    source.graph,
  ));
  if (!published) publishPhysical(input, source.graph.ifcPaths, catalog);
  // A later read may repair a temporarily incomplete source. Never pair it with
  // downstream snapshots produced for a different coverage of that source.
  const reusableSource = reusable(source);
  const downstream = reusableSource ? input : { ...input, cache: undefined };
  const entityKey = [
    sourceKey,
    ENGINEERING_RECOGNITION_VERSION,
    ENGINEERING_CATALOG_VERSION,
  ].join("|");
  const snapshot = await cachedDomain(
    downstream,
    "entities",
    entityKey,
    (v): v is EngineeringSnapshot => {
      const s = v as EngineeringSnapshot | undefined;
      return (
        s?.scope === input.sourceSha256 &&
        s.evidenceBinding?.scope === input.sourceSha256 &&
        s.rulesVersion === ENGINEERING_RECOGNITION_VERSION &&
        Array.isArray(s.entities)
      );
    },
    () => normalizeEngineeringSources(input.sourceSha256, source),
    (s) => !!s.recognitionCoverage?.complete,
  );
  const nav = await loadNavigation(downstream, entityKey, source, snapshot);
  const model = queryTrees(
    stationSummary(input, source, snapshot, nav),
    navTrees(nav),
    stationInspector(input, source, snapshot, nav),
  );
  return {
    ...model,
    reusablePhysical: reusableSource && !catalog.truncated,
    scene() {
      return stationScenePlan(
        source,
        snapshot,
        nav,
        catalog.occurrences,
        catalog.diagnostics.map((d) => d.documentPath + " · " + d.reason),
        catalog.matrixLayout,
      );
    },
  };
}

function stationSummary(
  input: MobileModelInput,
  source: EngineeringSources,
  snapshot: EngineeringSnapshot,
  nav: EngineeringNavigationData,
) {
  const diagnostics = [
    ...source.incompleteReasons,
    ...Object.values(nav.projectionErrors ?? {}),
  ];
  for (const model of source.models)
    if (model.error) diagnostics.push(model.path + " · " + model.error);
  for (const issue of source.graph.diagnostics.slice(0, 32))
    diagnostics.push(issue.source + " · " + issue.kind);
  const partial =
    !source.complete ||
    !!nav.projectionErrors ||
    snapshot.recognitionCoverage?.complete === false;
  return {
    kind: input.kind,
    partial,
    diagnostics,
    counts: {
      entries: input.entries.length,
      entities: snapshot.entities.length,
      pending: snapshot.pending.length,
      sources:
        source.graph.records.length +
        (source.graph.attributeRecords?.length ?? 0) +
        source.ifcRecords.length,
      ifcModels: source.models.length,
      ifcObjects: source.ifcRecords.length,
    },
  };
}

function loadStationSources(input: MobileModelInput, sourceKey: string) {
  return cachedDomain(
    input,
    "source",
    sourceKey,
    (v): v is StationSources => {
      const s = v as StationSources | undefined;
      return (
        s?.version === ENGINEERING_SOURCE_VERSION &&
        Array.isArray(s.graph?.records) &&
        [
          s.graph.cbmOccurrences,
          s.graph.references,
          s.graph.documents,
          s.graph.diagnostics,
          s.models,
          s.incompleteReasons,
          s.ifcRecords,
          s.spatialNodes,
        ].every(Array.isArray)
      );
    },
    () => buildSources(input),
    reusable,
  );
}

function loadNavigation(
  input: MobileModelInput,
  entityKey: string,
  source: EngineeringSources,
  snapshot: EngineeringSnapshot,
) {
  const navKey = [
    entityKey,
    ENGINEERING_NAVIGATION_VERSION,
    ENGINEERING_COMPOSITION_VERSION,
    INVENTORY_TEMPLATE_VERSION,
    SOURCE_TREE_TEMPLATE_VERSION,
    SYSTEM_PURPOSE_CONTENT,
    CATALOG_DISPLAY_CONTENT,
  ].join("|");
  return cachedDomain(
    input,
    "navigation",
    navKey,
    (v): v is EngineeringNavigationData => {
      const n = v as EngineeringNavigationData | undefined;
      return (
        n?.metadata?.scope === input.sourceSha256 &&
        n.sourceNodes instanceof Map &&
        n.sourceRows instanceof Map &&
        Array.isArray(n.sourceSearch) &&
        Array.isArray(n.compositionSearch) &&
        n.composition?.rowsByEntity instanceof Map &&
        n.inventory?.rowsByEntity instanceof Map &&
        n.composition?.nodes instanceof Map &&
        n.inventory?.nodes instanceof Map
      );
    },
    () => projectEngineeringNavigation(source, snapshot),
    (n) => !n.projectionErrors && !!snapshot.recognitionCoverage?.complete,
  );
}

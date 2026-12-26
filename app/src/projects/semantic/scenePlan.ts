import type { SourceGeometryOccurrence } from "@gim/gim-sdk/geometry";
import type { SourceRepresentation } from "@gim/gim-sdk/geometry";
import type { EngineeringSources } from "@gim/gim-sdk/source";
import type { EngineeringNavigationData } from "@gim/gim-sdk/projection";
import type { EngineeringSnapshot } from "@gim/gim-sdk/semantic";
import type { Selected } from "../semanticLayout";

export interface MobilePhysicalPlan {
  matrixLayout?: import("@gim/gim-sdk/parser").MatrixLayout;
  kind: string;
  roots: SourceGeometryOccurrence[];
  ifcPaths: string[];
}

export interface MobileSceneBindings {
  bindings: SourceRepresentation[];
  membership: {
    entities: Array<{ id: string }>;
    pending: Array<{ id: string }>;
    memberships: Array<{ sourceId: string; ownerId: string | null }>;
  };
  sourceRows: Map<string, Selected>;
  ownerRows: Map<string, Selected>;
}

export interface MobileScenePlan
  extends MobilePhysicalPlan, MobileSceneBindings {
  diagnostics: string[];
}

export function stationScenePlan(
  source: EngineeringSources,
  snapshot: EngineeringSnapshot,
  nav: EngineeringNavigationData,
  roots: SourceGeometryOccurrence[],
  diagnostics: string[],
  matrixLayout?: import("@gim/gim-sdk/parser").MatrixLayout,
): MobileScenePlan {
  const bindings: SourceRepresentation[] = [];
  for (const record of source.graph.records) {
    const dev = record.devOccurrence;
    if (dev)
      bindings.push({
        kind: "dev",
        sourceId: record.id,
        rootOccurrence: dev.rootSourceId,
        assemblyPath: dev.assemblyPath,
        devPath: record.source,
      });
  }
  for (const record of source.ifcRecords) {
    const ifc = record.ifcOccurrence;
    if (ifc)
      bindings.push({
        kind: "ifc",
        sourceId: record.id,
        modelId: ifc.modelId,
        expressId: ifc.expressId,
        globalId: ifc.globalId ?? "",
      });
  }
  const sourceRows = new Map<string, Selected>();
  for (const [sourceId, key] of nav.sourceRows) {
    const row = nav.sourceNodes.get(key);
    if (row)
      sourceRows.set(sourceId, {
        view: "source",
        key,
        title: row.title,
        sourceId,
      });
  }
  const ownerRows = new Map<string, Selected>();
  for (const entity of snapshot.entities) {
    const key = nav.inventory?.rowsByEntity.get(entity.id)?.[0];
    if (key)
      ownerRows.set(entity.id, {
        view: "inventory",
        key,
        title: entity.name,
        entityId: entity.id,
      });
  }
  return {
    kind: "substation",
    matrixLayout,
    roots,
    ifcPaths: source.graph.ifcPaths,
    bindings,
    sourceRows,
    ownerRows,
    diagnostics,
    membership: {
      entities: snapshot.entities.map(({ id }) => ({ id })),
      pending: snapshot.pending.map(({ id }) => ({ id })),
      memberships: snapshot.memberships.map(({ sourceId, ownerId }) => ({
        sourceId,
        ownerId,
      })),
    },
  };
}

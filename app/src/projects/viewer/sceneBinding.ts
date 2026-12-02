import { EngineeringRepresentationIndex } from "@gim/gim-sdk/engineering";
import type { MobileScenePlan } from "../semantic/scenePlan";
import type { Selected } from "../semanticLayout";

export interface GeometryIdentity {
  root: string;
  assembly: string;
  modelId?: string;
  expressId?: number;
}

export class SceneBinding {
  private index: EngineeringRepresentationIndex<MobileScenePlan["membership"]>;
  private byRow = new Map<string, Selected>();
  constructor(private plan: MobileScenePlan) {
    this.index = new EngineeringRepresentationIndex(
      plan.membership,
      plan.bindings,
    );
    for (const row of plan.sourceRows.values()) this.byRow.set(row.key, row);
    for (const row of plan.ownerRows.values()) this.byRow.set(row.key, row);
  }
  sources(hit: GeometryIdentity) {
    if (hit.modelId !== undefined && hit.expressId !== undefined)
      return this.index.sourcesForIfc(hit.modelId, hit.expressId);
    return this.index.sourcesForDev(hit.root, { assemblyPath: hit.assembly });
  }
  pick(hit: GeometryIdentity): Selected | undefined {
    const sources = this.sources(hit);
    const matched = this.index.resolveSources(sources);
    if (matched.status === "bound") {
      const owner = this.plan.ownerRows.get(matched.ownerIds[0]);
      if (owner) return owner;
    }
    if (sources.length === 1) return this.plan.sourceRows.get(sources[0]);
    return undefined;
  }
  mask(selection?: Selected) {
    if (!selection) return new Set<string>();
    const row = this.byRow.get(selection.key);
    const owner = selection.entityId ?? row?.entityId;
    if (owner) return this.index.sourcesForOwners(new Set([owner]));
    const source = selection.sourceId ?? row?.sourceId;
    if (!source) return new Set<string>();
    const ids = new Set([source]);
    if (selection.view === "assembly") {
      const prefix = source + "/";
      for (const id of this.plan.sourceRows.keys())
        if (id.startsWith(prefix)) ids.add(id);
    }
    return ids;
  }
}

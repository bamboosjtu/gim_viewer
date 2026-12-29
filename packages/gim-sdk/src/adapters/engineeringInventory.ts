import type {
  EngineeringSnapshot,
  SourceMembership,
} from "../semantic/types.js";
import type { EngineeringSources } from "../source/buildSources.js";
import { inventoryGaps } from "./inventoryCoverage.js";

function confirmedType(member: SourceMembership) {
  const { componentType, standardClass } = member.interpretation;
  if (componentType?.status === "confirmed" && componentType.id)
    return "component:" + componentType.id;
  return standardClass?.status === "confirmed" ? standardClass.id : null;
}

function hierarchySources(sources: EngineeringSources) {
  const g = sources.graph;
  const documents = g.documents
    .filter((d) => /\.cbm$/i.test(d.path))
    .map((d) => {
      const name = d.fields.find((f) =>
        /^(?:NAME|SYSTEMNAME\d*|PARTNAME)$/i.test(f.keys[0]),
      );
      return {
        path: d.path,
        fields: name ? [{ keys: [name.keys[0]], value: name.value }] : [],
      };
    });
  return {
    graph: {
      cbmOccurrences: g.cbmOccurrences,
      documents,
      records: g.records.map((r) => ({
        id: r.id,
        source: r.source,
        devOccurrence: r.devOccurrence,
      })),
      attributeRecords: g.attributeRecords?.map((r) => ({
        id: r.id,
        context: r.context,
      })),
    },
    spatialNodes: sources.spatialNodes.map(
      ({ key, parentKey, name, ifcType, sourcePath }) => ({
        key,
        parentKey,
        name,
        ifcType,
        sourcePath,
      }),
    ),
    ifcRecords: sources.ifcRecords.map((r) => ({
      id: r.id,
      context: r.context,
      sources: [r.sources[0]],
      ifcOccurrence: r.ifcOccurrence,
    })),
  };
}

/** Package-local identities and evidence addresses from the published recognition revision. */
export function engineeringInventory(
  snapshot: EngineeringSnapshot,
  sources: EngineeringSources,
) {
  const entities = snapshot.entities.map((e) => ({
    id: e.id,
    name: e.name,
    level: "instance",
    ownerId: null as string | null,
    parentId: null as string | null,
    sourceIds: e.sourceIds,
    entityTypeId:
      e.standardClass?.status === "confirmed" ? e.standardClass.id : null,
  }));
  for (const member of snapshot.memberships) {
    if (member.interpretation.meaning !== "part") continue;
    const confirmed =
      member.ownerId &&
      member.interpretation.membershipStatus === "confirmed" &&
      !member.compositionCandidates?.length;
    entities.push({
      id: member.sourceId,
      level: "component",
      name: member.interpretation.sourceName ?? member.sourceId,
      entityTypeId: confirmed ? confirmedType(member) : null,
      sourceIds: [member.sourceId],
      ownerId: member.ownerId,
      parentId: member.parentPartId ?? member.ownerId,
    });
  }
  const graph = sources.graph;
  const gaps = inventoryGaps(graph);
  const cbms = new Map(
    graph.cbmOccurrences.map((row) => [row.id, row.documentPath]),
  );
  const blocked = new Set(
    graph.references
      .filter(
        (ref) => ref.status !== "resolved" && /\.fam\$?$/i.test(ref.value),
      )
      .map((ref) => ref.owner),
  );
  for (const d of graph.diagnostics)
    if (
      d.kind === "read-failed" ||
      (d.kind === "ambiguous-field" && /FAMILY/i.test(d.field ?? ""))
    )
      blocked.add(d.source);
  const blockedSources = [...graph.records, ...(graph.attributeRecords ?? [])]
    .filter((r) =>
      [...r.sources, cbms.get(r.devOccurrence?.cbmOccurrenceId ?? "")].some(
        (p) => p && blocked.has(p),
      ),
    )
    .map((r) => r.id);
  return {
    recognitionVersion: snapshot.rulesVersion,
    entities,
    complete:
      !gaps.length &&
      sources.complete &&
      snapshot.recognitionCoverage?.complete !== false,
    ...(gaps.length ? { gaps } : {}),
    hierarchy: hierarchySources(sources),
    families: graph.familyAssignments ?? [],
    blockedSources,
    ifcPaths: graph.ifcPaths,
    ownership: snapshot.memberships.map(
      (m) => [m.sourceId, m.ownerId] as const,
    ),
    pending: snapshot.pending.map((p) => ({
      id: p.id,
      sourceIds: p.sourceIds,
    })),
  };
}

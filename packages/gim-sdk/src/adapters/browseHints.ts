import { bestBrowseClass } from "../semantic/semantic.js";
import { instanceTitles, circuitLabel } from "./instanceTitles.js";
import type { EngineeringSnapshot } from "../semantic/types.js";
import type { EngineeringSources } from "../source/buildSources.js";
import type { SourceRecord } from "../shared/sourceRecord.js";

const facilityTypes = new Map<string, readonly [string, string]>([
  ["IFCPILE", ["C04", "基础桩"]],
  ["IFCFOOTING", ["C04", "基础"]],
  ["IFCBEAM", ["C02", "梁"]],
  ["IFCCOLUMN", ["C02", "柱"]],
  ["IFCMEMBER", ["C02", "结构杆件"]],
  ["IFCPLATE", ["C02", "结构板件"]],
  ["IFCSLAB", ["C02", "楼板"]],
  ["IFCWALL", ["C02", "墙体"]],
  ["IFCWALLSTANDARDCASE", ["C02", "墙体"]],
  ["IFCWINDOW", ["C02", "窗"]],
  ["IFCDOOR", ["C02", "门"]],
  ["IFCSPACEHEATER", ["M10", "供暖设备"]],
  ["IFCFIRESUPPRESSIONTERMINAL", ["C06", "消防末端"]],
  ["IFCSENSOR", ["C06", "传感器"]],
  ["IFCFLOWMETER", ["M10", "流量仪表"]],
  ["IFCTRANSPORTELEMENT", ["C02", "运输设施"]],
  ["IFCINTERCEPTOR", ["M10", "截流设备"]],
  ["IFCDISTRIBUTIONSYSTEM", ["C06", "管网系统"]],
  ["IFCFLOWSEGMENT", ["M10", "管段"]],
  ["IFCFLOWFITTING", ["M10", "管件"]],
  ["IFCFLOWTERMINAL", ["M10", "管网末端"]],
  ["IFCVALVE", ["M10", "阀门"]],
  ["IFCFLOWCONTROLLER", ["M10", "流量控制设备"]],
  ["IFCFLOWMOVINGDEVICE", ["M10", "输送设备"]],
  ["IFCWASTETERMINAL", ["M10", "排水末端"]],
  ["IFCCABLESEGMENT", ["M07", "电缆"]],
  ["IFCDISTRIBUTIONCONTROLELEMENT", ["C06", "控制设备"]],
]);

function systemHints(sources: EngineeringSources) {
  const docs = new Map(sources.graph.documents.map((doc) => [doc.path, doc]));
  const names = new Map<string, string>();
  for (const node of sources.graph.cbmOccurrences) {
    const parent = node.parentId && names.get(node.parentId);
    const fields = /^F3(?:SYSTEM)?$/i.test(node.entityName ?? "")
      ? docs.get(node.documentPath)?.fields
      : undefined;
    const label = fields
      ?.filter((f) => /^SYSTEMNAME\d+$/i.test(f.keys[0]))
      .map((f) => f.value)
      .join(" ");
    if (label || parent) names.set(node.id, label || parent!);
  }
  for (const match of sources.ifcMatches) {
    const label = names.get(match.cbmOccurrenceId);
    if (label && match.status === "confirmed")
      names.set(match.ifcSourceIds[0], label);
  }
  return names;
}

// A weak prior for generic objects, learned only from already identified
// peers. Never feed a previous guess back into the next decision.
function peerDirectory(
  snapshot: EngineeringSnapshot,
  index: ReadonlyMap<string, SourceRecord>,
  systems: ReadonlyMap<string, string>,
) {
  function scope(r: SourceRecord) {
    const parent =
      r.ifcOccurrence?.modelId ??
      systems.get(r.devOccurrence?.cbmOccurrenceId ?? "");
    return parent && JSON.stringify([r.track, parent, r.source_type]);
  }
  const votes = new Map<string, Map<string, number>>();
  for (const entity of snapshot.entities) {
    if (entity.browseClass) continue;
    if (
      entity.category === "U-OBJECT" ||
      entity.classificationStatus !== "confirmed"
    )
      continue;
    const record = index.get(entity.sourceIds[0]);
    const key = record && scope(record);
    if (!key) continue;
    const group = votes.get(key) ?? new Map<string, number>();
    group.set(entity.category, (group.get(entity.category) ?? 0) + 1);
    votes.set(key, group);
  }
  const result = new Map<string, string>();
  for (const [key, group] of votes) {
    const [best, next] = [...group].sort((a, b) => b[1] - a[1]);
    if (best[1] >= 2 && best[1] > (next?.[1] ?? 0)) result.set(key, best[0]);
  }
  return (root: SourceRecord | undefined) => {
    const key = root && scope(root);
    return key ? result.get(key) : undefined;
  };
}

/** Rank navigation hints only after the source partition has been committed.
 * Use the subtree root's own name. A child label cannot rename its owner. */
export function supplyBrowseHints(
  snapshot: EngineeringSnapshot,
  sources: EngineeringSources,
  records: readonly SourceRecord[],
) {
  const index = new Map(records.map((record) => [record.id, record]));
  const systems = systemHints(sources);
  const peers = peerDirectory(snapshot, index, systems);
  function hints(ids: readonly string[], name: string) {
    let root: SourceRecord | undefined,
      assembly: readonly [string, string] | undefined;
    for (const id of ids) {
      const r = index.get(id);
      if (!r) continue;
      if (!root || (root.parent && !r.parent)) root = r;
      if (r.source_type.toLowerCase() === "hvbushing")
        assembly = ["E01", "变压器"];
    }
    const system = systems.get(
      root?.devOccurrence?.cbmOccurrenceId ?? root?.id ?? "",
    );
    return {
      name: root?.name && root.name !== name ? name + " " + root.name : name,
      type: facilityTypes.get(root?.source_type.toUpperCase() ?? ""),
      system,
      peers: peers(root),
      assembly: ids.length > 1 ? assembly : undefined,
      isFacility: root?.track === "ifc",
    };
  }
  const titles = instanceTitles(index, sources.graph.cbmOccurrences);
  for (const entity of snapshot.entities) {
    if (
      !entity.browseClass &&
      (entity.standardClass?.status !== "confirmed" ||
        entity.category === "U-OBJECT")
    )
      entity.browseClass = bestBrowseClass(
        entity,
        hints(entity.sourceIds, entity.name),
      );
    circuitLabel(entity, index);
    titles.add(entity);
  }
  titles.finish();
  for (const group of snapshot.pending) {
    const first = index.get(group.sourceIds[0]);
    group.name = first?.name || first?.source_type || "";
    const input = hints(group.sourceIds, group.name);
    if (group.reason === "neutral_set_main_unresolved")
      input.type = ["E09", "中性点成套设备"];
    group.browseClass = bestBrowseClass({ category: "U-OBJECT" }, input);
  }
}

import {
  adaptSystemDeclaration,
  isSystemLabel,
  validContextName,
} from "../semantic/catalog/systemPurpose.js";
import type { SourceRecord } from "../shared/sourceRecord.js";
import type { SourceDocument } from "../source/sourceDocuments.js";
import { engineeringSourceRecords } from "../shared/sourceRecordSelectors.js";
import type { EngineeringSnapshot, EvidenceValue } from "../semantic/types.js";
import type { CompositionDeclaration } from "./composition.js";
import {
  canonicalBuildingName,
  declaredEngineeringComposition,
  type CompositionContextEvidence,
} from "./compositionTemplate.js";
import type {
  EngineeringSources,
  EngineeringSpatialContext,
} from "../source/buildSources.js";

/** File/placement hints belong to source adaptation and spatial refinement,
 * rather than the format-neutral composition template. */
export interface SourceCompositionEvidence extends CompositionContextEvidence {
  sourceHints?: string[];
  positions?: number[][];
}

/** Only organizational CBMs may use NAME/PARTNAME as a system declaration. */
function declarationNames(
  doc: SourceDocument | undefined,
  entityName: string | undefined,
): EvidenceValue[] {
  if (!doc) return [];
  const names = doc.fields
    .filter((field) => /^SYSTEMNAME\d+$/i.test(field.keys[0]))
    .sort(
      (a, b) =>
        Number(a.keys[0].slice("SYSTEMNAME".length)) -
        Number(b.keys[0].slice("SYSTEMNAME".length)),
    );
  const selected =
    names.some((field) => validContextName(field.value)) ||
    !/^F\d+System$/i.test(entityName ?? "")
      ? names
      : doc.fields.filter((field) =>
          /^(?:NAME|PARTNAME)$/i.test(field.keys[0]),
        );
  return selected.map((field) => ({
    value: field.value,
    evidenceId: `${doc.path}:${field.line}`,
  }));
}

/** Adapt only declared source context and real composition/association edges.
 * Domain mapping receives no F labels, file hierarchy depth, viewer or bounds. */
export function collectCompositionEvidence(
  sources: EngineeringSources,
  snapshot: EngineeringSnapshot,
  spatial: ReadonlyMap<string, EngineeringSpatialContext>,
): SourceCompositionEvidence[] {
  const records = new Map(
    engineeringSourceRecords(sources.graph, sources.ifcRecords).map(
      (record) => [record.id, record],
    ),
  );
  const cbm = new Map(
    sources.graph.cbmOccurrences.map((node) => [node.id, node]),
  );
  const docs = new Map(sources.graph.documents.map((doc) => [doc.path, doc]));
  type Declaration = ReturnType<typeof adaptSystemDeclaration>;
  const declarations = new Map<string, Declaration | undefined>();
  function context(key: string): Declaration | undefined {
    if (declarations.has(key)) return declarations.get(key);
    const node = cbm.get(key);
    if (!node) return;
    const own = declarationNames(docs.get(node.documentPath), node.entityName);
    const parent = node.parentId ? context(node.parentId) : undefined;
    const result = own.length
      ? adaptSystemDeclaration([...(parent?.names ?? []), ...own])
      : parent;
    declarations.set(key, result);
    return result;
  }
  const cbmBySource = new Map<string, Set<string>>();
  function link(sourceId: string, occurrence: string): void {
    const keys = cbmBySource.get(sourceId) ?? new Set();
    keys.add(occurrence);
    cbmBySource.set(sourceId, keys);
  }
  for (const record of engineeringSourceRecords(sources.graph))
    for (const key of record.context) if (cbm.has(key)) link(record.id, key);
  for (const alias of sources.graph.aliases)
    if (alias.status === "confirmed")
      for (const source of alias.candidates) link(source, alias.sourceId);
  for (const match of sources.ifcMatches)
    if (match.status === "confirmed")
      for (const source of match.ifcSourceIds)
        link(source, match.cbmOccurrenceId);
  const sourceContexts = new Map<string, Declaration[]>();
  function sourceContext(
    id: string,
    active = new Set<string>(),
  ): Declaration[] {
    const old = sourceContexts.get(id);
    if (old) return old;
    if (active.has(id)) return [];
    const record = records.get(id);
    if (!record) return [];
    const keys = cbmBySource.get(id),
      next = new Set(active);
    next.add(id);
    const result = keys?.size
      ? [...keys].flatMap((key) => context(key) ?? [])
      : record.parent
        ? sourceContext(record.parent, next)
        : [];
    sourceContexts.set(id, result);
    return result;
  }
  const spaces = new Map<string, CompositionContextEvidence["spaces"]>();
  function sourceSpaces(id: string): CompositionContextEvidence["spaces"] {
    const old = spaces.get(id);
    if (old) return old;
    const result: CompositionContextEvidence["spaces"] = [];
    for (const key of records.get(id)?.context ?? []) {
      const seen = new Set<string>(),
        floors: EvidenceValue[] = [];
      let cursor: string | null = key;
      while (cursor && !seen.has(cursor)) {
        seen.add(cursor);
        const node = spatial.get(cursor);
        if (!node) break;
        const declared = node.longName || node.name;
        const usable =
          !!declared &&
          !/总平面|Default Building|^(?:Building|Storey|Project|Site|建筑|模型\s*\d*)$/i.test(
            declared.trim(),
          ) &&
          !declared.startsWith("&");
        // IFC building names are frequently exporter placeholders such as
        // "总平面"/"Default Building"; the delivery file name is a valid
        // source-backed fallback, but only when it names a building.
        const value = {
          value:
            canonicalBuildingName(declared) ||
            (usable ? declared : "") ||
            canonicalBuildingName(node.sourcePath) ||
            declared,
          evidenceId: `${node.sourcePath}#${node.expressId}`,
          ...(node.elevationMetres !== undefined
            ? { elevationMetres: node.elevationMetres }
            : {}),
        };
        if (node.kind === "storey") floors.unshift(value);
        if (node.kind === "building") {
          result.push({
            building: value,
            systemLabel: isSystemLabel(value.value),
            storeys: floors,
          });
          break;
        }
        cursor = node.parentKey;
      }
    }
    spaces.set(id, result);
    return result;
  }
  const owners = new Map(
    snapshot.memberships.map((member) => [member.sourceId, member.ownerId]),
  );
  const locations = new Map(
    (sources.locations ?? []).map((row) => [row.sourceId, row.position]),
  );
  const relationships = new Map<string, string[]>();
  for (const relation of snapshot.relationships) {
    const ids = relationships.get(relation.from) ?? [];
    ids.push(relation.to);
    relationships.set(relation.from, ids);
  }
  const availableBuildings: EvidenceValue[] = [];
  const seenBuildings = new Set<string>();
  for (const record of sources.ifcRecords)
    for (const path of record.sources) {
      const value = canonicalBuildingName(path);
      if (value && !seenBuildings.has(value)) {
        seenBuildings.add(value);
        availableBuildings.push({ value, evidenceId: path });
      }
    }
  const delivery = deliveryHints();
  const evidence: SourceCompositionEvidence[] = snapshot.entities.map(
    (entity) => {
      const declarations = new Map<string, Declaration>(),
        ownSpaces = new Map<
          string,
          CompositionContextEvidence["spaces"][number]
        >(),
        hostIds = new Set(relationships.get(entity.id) ?? []);
      for (const id of entity.sourceIds) {
        for (const declaration of sourceContext(id))
          declarations.set(
            declaration.names.map((name) => name.evidenceId).join("|"),
            declaration,
          );
        for (const space of sourceSpaces(id))
          ownSpaces.set(
            [
              space.building.evidenceId,
              ...space.storeys.map((f) => f.evidenceId),
            ].join("|"),
            space,
          );
        let parent = records.get(id)?.parent;
        const seen = new Set<string>();
        while (parent && !seen.has(parent)) {
          seen.add(parent);
          const owner = owners.get(parent);
          if (owner && owner !== entity.id) {
            hostIds.add(owner);
            break;
          }
          parent = records.get(parent)?.parent;
        }
      }
      const tracks = new Set(
        entity.sourceIds
          .map((id) => records.get(id)?.track)
          .filter((track): track is "dev" | "ifc" => !!track),
      );
      const sourceHints = [
        ...new Set(
          entity.sourceIds.flatMap((id) => records.get(id)?.sources ?? []),
        ),
      ];
      const voltageGrade = tracks.has("dev")
        ? placementVoltage(records.get(entity.sourceIds[0]))
        : undefined;
      return {
        ...(voltageGrade ? { voltageGrade } : {}),
        entityId: entity.id,
        declarations: [...declarations.values()],
        spaces: [...ownSpaces.values()],
        hostEntityIds: [...hostIds],
        sourceHints,
        ...delivery(sourceHints),
        availableBuildings,
        positions: entity.sourceIds.flatMap((id) =>
          locations.has(id) ? [locations.get(id)!] : [],
        ),
        track: tracks.size === 1 ? [...tracks][0] : "mixed",
      };
    },
  );
  return evidence;
}

export function collectDeclaredCompositionContexts(
  sources: EngineeringSources,
): CompositionDeclaration[] {
  const docs = new Map(sources.graph.documents.map((doc) => [doc.path, doc]));
  return declaredEngineeringComposition(
    sources.graph.cbmOccurrences.map((occurrence) => ({
      contextId: occurrence.id,
      ...adaptSystemDeclaration(
        declarationNames(
          docs.get(occurrence.documentPath),
          occurrence.entityName,
        ),
      ),
    })),
  );
}

// Only the placed device's declared grid grade, never a model rating or a
// component's insulation level. Conflicting grades do not select a system.
function placementVoltage(record?: SourceRecord): number | undefined {
  if (record?.track !== "dev") return;
  let grade: number | undefined;
  for (const field of record.properties) {
    if (!field.keys?.some((k) => /^(?:voltage_grade|电压等级)$/i.test(k)))
      continue;
    const m = field.value
      .trim()
      .match(/^(?:AC|交流)?\s*(\d+(?:\.\d+)?)\s*(?:kV|千伏)$/i);
    if (!m) continue;
    const n = Number(m[1]);
    if (grade !== undefined && grade !== n) return;
    grade = n;
  }
  return grade;
}

function areaNames(sourceHints: string[]) {
  return sourceHints.flatMap((path) => {
    const name = path.split(/[\\/]/).pop() ?? "";
    const main = /^主变(?:压器)?(?:区域|基础|防火墙)/.test(name);
    const distribution = name.match(
      /^(\d+)\s*(?:kV|千伏)?(?:配电装置|区域|构架|支架|设备基础|HGIS基础|GIS基础)/i,
    );
    const value = main
      ? "主变区域"
      : distribution
        ? `${distribution[1]}千伏配电装置区域`
        : "";
    return value ? [{ value, evidenceId: path }] : [];
  });
}

function describeDelivery(paths: string[]) {
  const deliveryAreaNames = areaNames(paths);
  return {
    deliveryBuildingNames: paths.flatMap((path) => {
      const value = canonicalBuildingName(path);
      return value ? [{ value, evidenceId: path }] : [];
    }),
    deliveryAreaNames,
    deliverySystems: deliveryAreaNames.flatMap(
      (name) => adaptSystemDeclaration([name]).systems,
    ),
    deliveryStructureNames: paths.flatMap((path) =>
      /主变(?:区域)?防火墙/.test(path) && !/基础|构架|支架/.test(path)
        ? [{ value: "防火墙", evidenceId: path }]
        : [],
    ),
  };
}

// Many thousands of products can share a single IFC delivery context.
function deliveryHints() {
  const cache = new Map<string, ReturnType<typeof describeDelivery>>();
  return (paths: string[]) => {
    if (paths.length !== 1) return describeDelivery(paths);
    let value = cache.get(paths[0]);
    if (!value) cache.set(paths[0], (value = describeDelivery(paths)));
    return value;
  };
}

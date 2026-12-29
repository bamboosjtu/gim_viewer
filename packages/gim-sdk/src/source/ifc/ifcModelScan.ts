import {
  type SpatialKind,
  type IfcPropertyGroup,
  type IfcSpatialNode,
  type IfcSpatialObject,
  type IfcPropertyValue,
  type IfcPlacementSummary,
} from "../ifcSpatialTypes.js";
import { isIfcNavigationObjectType } from "../ifcProductTypes.js";
import { type IfcEntry } from "./scanTypes.js";
import {
  type RawIfcEntity,
  type ScannedIfcEntity,
} from "../../parser/ifcStep.js";
import {
  IfcStepSegments,
  type IfcModelText,
  materializeModelEntity,
  matchModelToken,
  scanModelText,
} from "./ifcModelText.js";
import { IfcPlacementOffsets } from "./ifcPlacementOffsets.js";
import { createIfcPlacementResolver, parseLengthUnit } from "./ifcPlacement.js";
import {
  type SelectiveIfcScanResult,
  type IfcStepScanObserver,
  type ParsedIfcModel,
  type IfcSpatialParseProfile,
} from "./scanTypes.js";
import {
  indexIfcObjectRelationships,
  projectIfcSpatialRelationships,
} from "./ifcSpatialRelationships.js";
import {
  parseString,
  parseRef,
  isIfcRootLikeType,
  parseRefs,
  isIfcPlaceholder,
  shortenIfcLabel,
  meaningfulIfcString,
  meaningfulIfcEnum,
  parseIfcNumber,
} from "./ifcStepValues.js";
import { spatialKey, objectKey } from "./ifcSpatialKeys.js";
import { isIfcInternalDefinitionType } from "../ifcOutwardProduct.js";

const SPATIAL_TYPES: ReadonlyMap<string, SpatialKind> = new Map([
  ["IFCPROJECT", "project"],
  ["IFCSITE", "site"],
  ["IFCBUILDING", "building"],
  ["IFCBUILDINGSTOREY", "storey"],
  ["IFCSPACE", "space"],
  ["IFCZONE", "zone"],
  ["IFCSPATIALZONE", "zone"],
]);

function makeSpatialNode(
  entry: IfcEntry,
  record: RawIfcEntity,
  kind: SpatialKind,
  globalId: string,
  name: string,
  placementResolver: ReturnType<typeof createIfcPlacementResolver>,
): IfcSpatialNode {
  return {
    key: spatialKey(entry.modelId, record.expressId),
    modelId: entry.modelId,
    expressId: record.expressId,
    ifcType: record.ifcType,
    kind,
    globalId,
    name,
    ...ifcSpatialMetadata(record.args),
    ...(spatialElevation(record.ifcType, record.args) != null
      ? { elevation: spatialElevation(record.ifcType, record.args)! }
      : {}),
    propertyDataDeferred: true,
    ...(placementResolver.resolve(parseRef(record.args[5]))
      ? { placement: placementResolver.resolve(parseRef(record.args[5]))! }
      : {}),
    parentKey: null,
    childKeys: [],
    directObjectKeys: [],
    boundaryObjectKeys: [],
    decompositionObjectKeys: [],
    hostObjectKeys: [],
    objectKeys: [],
    sourcePath: entry.path,
  };
}

function makeSpatialObject(
  entry: IfcEntry,
  record: RawIfcEntity,
  name: string,
  globalId: string,
  placement: IfcPlacementSummary | null,
  scan: SelectiveIfcScanResult,
  indexed: ReturnType<typeof indexIfcObjectRelationships>,
  properties: IfcPropertyGroup[] | undefined,
): IfcSpatialObject {
  const { expressId, ifcType, args } = record;
  const parent = indexed.parentIdByObjectId.get(expressId);
  const relationships = indexed.relationshipTypesByObjectId.get(expressId);
  const host = scan.hostObjectIdsByChildId.get(expressId)?.[0];
  return {
    key: objectKey(entry.modelId, expressId),
    modelId: entry.modelId,
    expressId,
    ifcType,
    globalId:
      scan.spatialContainedIds.has(expressId) || isIfcRootLikeType(ifcType)
        ? globalId
        : "",
    name,
    sourceName: parseString(args[2]),
    propertyDataDeferred: true,
    ...ifcObjectMetadata(args, properties, placement ?? undefined),
    parentObjectKey:
      parent === undefined ? null : objectKey(entry.modelId, parent),
    childObjectKeys: (indexed.childIdsByObjectId.get(expressId) ?? []).map(
      (id) => objectKey(entry.modelId, id),
    ),
    relationshipCount: indexed.relationshipCountByObjectId.get(expressId) ?? 0,
    ...(relationships
      ? { relationshipTypes: Object.fromEntries(relationships) }
      : {}),
    hostObjectKey: host === undefined ? null : objectKey(entry.modelId, host),
    spatialKey: null,
    spatialKeys: [],
    spatialContainment: null,
    sourcePath: entry.path,
  };
}

function buildIfcSpatialObjects(
  entry: IfcEntry,
  selectedRecords: readonly RawIfcEntity[],
  placementResolver: ReturnType<typeof createIfcPlacementResolver>,
  scan: SelectiveIfcScanResult,
  indexed: ReturnType<typeof indexIfcObjectRelationships>,
  identityProperties: ReadonlyMap<number, IfcPropertyGroup[]>,
) {
  const { spatialContainedIds } = scan;
  const spatialEntities: IfcSpatialNode[] = [];
  const spatialById = new Map<number, IfcSpatialNode>();
  const objects: IfcSpatialObject[] = [];
  for (const record of selectedRecords) {
    const kind = SPATIAL_TYPES.get(record.ifcType);
    const globalId = parseString(record.args[0]);
    const name = displayIfcName(record.ifcType, record.args, record.expressId);
    if (kind) {
      const node = makeSpatialNode(
        entry,
        record,
        kind,
        globalId,
        name,
        placementResolver,
      );
      spatialEntities.push(node);
      spatialById.set(record.expressId, node);
      continue;
    }
    const isContained = spatialContainedIds.has(record.expressId);
    // 只将 IFC 产品/构件和空间关系明确引用的记录纳入可浏览对象集合。
    // `isContained` 允许兼容厂商扩展的 IFC 产品类型；产品类型判断则补齐
    // 没有空间容器但仍应在“未落入空间”分组中可检索的实体。
    if (
      !isIfcInternalDefinitionType(record.ifcType) &&
      (isContained || (globalId && isIfcNavigationObjectType(record.ifcType)))
    ) {
      objects.push(
        makeSpatialObject(
          entry,
          record,
          name,
          globalId,
          placementResolver.resolve(parseRef(record.args[5])),
          scan,
          indexed,
          identityProperties.get(record.expressId),
        ),
      );
    }
  }
  return { spatialEntities, spatialById, objects };
}

function collectIfcNavigationIds(
  selectedRecords: RawIfcEntity[],
  spatialContainedIds: ReadonlySet<number>,
  spatialRelationIds: ReadonlySet<number>,
): Set<number> {
  const navigationIds = new Set<number>();
  for (const record of selectedRecords) {
    const kind = SPATIAL_TYPES.get(record.ifcType);
    if (kind) continue;
    const globalId = parseString(record.args[0]);
    if (
      spatialContainedIds.has(record.expressId) ||
      spatialRelationIds.has(record.expressId) ||
      (globalId && isIfcNavigationObjectType(record.ifcType))
    ) {
      navigationIds.add(record.expressId);
    }
  }
  return navigationIds;
}

function scanModelRecords(
  entry: IfcEntry,
  text: IfcModelText,
  sourceBytes?: number,
  observer?: IfcStepScanObserver,
) {
  const stepStarted = performance.now();
  const scan = scanIfcSemanticPass1(text);
  const stepScanMs = performance.now() - stepStarted;
  const selectedRecords = [...scan.selectedById.values()];
  const placementStarted = performance.now();
  // 仅针对空间/导航对象实际引用的 placement 做第二阶段扫描。placement
  // 记录可能引用文件中更早出现的父级/点/方向，因此 helper 会在需要时
  // 重扫直到引用闭包稳定；任何 IFCCARTESIANPOINT/IFCDIRECTION 都不会
  // 进入全量 detail map。
  const placementById = collectIfcPlacementClosure(
    text,
    scan.placementRoots,
    scan.placementCandidates,
  );
  const placementDetailMs = performance.now() - placementStarted;
  const placementEntityCount = placementById.size;
  const placementCandidateCount = countPlacementCandidates(
    scan.totalTypeCounts,
  );
  observer?.onStepScan?.({
    modelId: entry.modelId,
    entryPath: entry.path,
    sourceBytes: sourceBytes ?? text.length,
    rawEntityCount: scan.rawEntityCount,
    stepScanMs,
    retainedEntityCount: selectedRecords.length + scan.relationships.length,
    placementCandidateCount,
    placementEntityCount,
  });
  const lengthUnit = parseLengthUnit(scan.selectedById);
  const placementResolver = createIfcPlacementResolver(
    placementById,
    lengthUnit,
  );

  return {
    scan,
    selectedRecords,
    lengthUnit,
    placementResolver,
    stepScanMs,
    placementDetailMs,
    placementEntityCount,
    placementCandidateCount,
  };
}

function readModelProperties(
  text: IfcModelText,
  records: ReturnType<typeof scanModelRecords>,
  fields: readonly string[],
) {
  const { scan, selectedRecords } = records;
  const identityStarted = performance.now();
  const identityProperties = collectProxyIdentityProperties(
    text,
    selectedRecords,
    scan.relationships,
    fields,
  );
  // 代理对象只提前读取分类必需的类别字段；其余面板详情仍按需读取。
  const propertyMs = performance.now() - identityStarted;
  const propertyEntityCount = scan.propertyEntityCount;
  const quantityEntityCount = scan.quantityEntityCount;
  const propertyValueCount = [...identityProperties.values()].reduce(
    (sum, groups) =>
      sum + groups.reduce((n, group) => n + group.values.length, 0),
    0,
  );
  const quantityValueCount = 0;
  const materialEntityCount = scan.materialEntityCount;
  const classificationEntityCount = scan.classificationEntityCount;

  return {
    identityProperties,
    propertyMs,
    propertyValueCount,
    propertyEntityCount,
    quantityEntityCount,
    quantityValueCount,
    materialEntityCount,
    classificationEntityCount,
  };
}

function projectModelGraph(
  entry: IfcEntry,
  records: ReturnType<typeof scanModelRecords>,
  identityProperties: ReadonlyMap<number, IfcPropertyGroup[]>,
) {
  const { scan, selectedRecords, placementResolver } = records;
  const navigationIds = collectIfcNavigationIds(
    selectedRecords,
    scan.spatialContainedIds,
    scan.spatialRelationIds,
  );
  const relationshipStarted = performance.now();
  const indexedRelationships = indexIfcObjectRelationships(scan, navigationIds);
  const { relationshipRecordCount, relationshipReferenceCount } =
    indexedRelationships;

  const spatialStarted = performance.now();
  const { spatialEntities, spatialById, objects } = buildIfcSpatialObjects(
    entry,
    selectedRecords,
    placementResolver,
    scan,
    indexedRelationships,
    identityProperties,
  );
  const spatialEntityMs = performance.now() - spatialStarted;

  // resourceTypeCounts 仍反映完整 STEP 文件画像，但只扣除真正进入
  // Spatial Core 的空间/导航对象；属性、材质、分类、几何资源和关系
  // 记录不会被展开成长期对象。
  const resourceTypeCounts = new Map(scan.totalTypeCounts);
  const consumeResourceType = (ifcType: string): void => {
    const remaining = (resourceTypeCounts.get(ifcType) ?? 0) - 1;
    if (remaining > 0) resourceTypeCounts.set(ifcType, remaining);
    else resourceTypeCounts.delete(ifcType);
  };
  for (const node of spatialEntities) consumeResourceType(node.ifcType);
  for (const object of objects) consumeResourceType(object.ifcType);

  projectIfcSpatialRelationships(scan, objects, spatialEntities, spatialById);

  const relationshipMs = performance.now() - relationshipStarted;

  const finalizeStarted = performance.now();
  const containedObjectCount = objects.filter(
    (object) => object.spatialKeys.length > 0,
  ).length;
  const directContainedObjectCount = objects.filter(
    (object) => object.spatialContainment === "direct",
  ).length;
  const finalizeMs = performance.now() - finalizeStarted;
  return {
    spatialEntities,
    objects,
    resourceTypeCounts,
    relationshipRecordCount,
    relationshipReferenceCount,
    spatialEntityMs,
    relationshipMs,
    containedObjectCount,
    directContainedObjectCount,
    finalizeMs,
  };
}

function modelScanProfile(
  entry: IfcEntry,
  sourceBytes: number,
  parseStarted: number,
  records: ReturnType<typeof scanModelRecords>,
  properties: ReturnType<typeof readModelProperties>,
  projection: ReturnType<typeof projectModelGraph>,
): IfcSpatialParseProfile {
  const {
    scan,
    selectedRecords,
    stepScanMs,
    placementDetailMs,
    placementEntityCount,
    placementCandidateCount,
  } = records;
  const {
    propertyMs,
    propertyEntityCount,
    quantityEntityCount,
    propertyValueCount,
    quantityValueCount,
    materialEntityCount,
    classificationEntityCount,
  } = properties;
  const {
    spatialEntities,
    objects,
    spatialEntityMs,
    relationshipMs,
    relationshipRecordCount,
    relationshipReferenceCount,
    finalizeMs,
    containedObjectCount,
  } = projection;
  return {
    modelId: entry.modelId,
    entryPath: entry.path,
    sourceBytes,
    totalMs: performance.now() - parseStarted,
    stepScanMs,
    rawEntityCount: scan.rawEntityCount,
    detailEntityCount:
      selectedRecords.length + scan.relationships.length + placementEntityCount,
    retainedEntityCount: selectedRecords.length + scan.relationships.length,
    placementEntityCount,
    placementCandidateCount,
    placementDetailMs,
    spatialEntityMs,
    spatialEntityCount: spatialEntities.length,
    propertyMs,
    propertyEntityCount,
    quantityEntityCount,
    propertyValueCount,
    quantityValueCount,
    materialEntityCount,
    classificationEntityCount,
    relationshipMs,
    relationshipRecordCount,
    relationshipReferenceCount,
    finalizeMs,
    objectCount: objects.length,
    containedObjectCount,
  };
}

function modelScanSummary(
  entry: IfcEntry,
  records: ReturnType<typeof scanModelRecords>,
  properties: ReturnType<typeof readModelProperties>,
  projection: ReturnType<typeof projectModelGraph>,
): ParsedIfcModel["summary"] {
  const { lengthUnit } = records;
  const { identityProperties, propertyValueCount, quantityValueCount } =
    properties;
  const {
    objects,
    spatialEntities,
    resourceTypeCounts,
    directContainedObjectCount,
    containedObjectCount,
  } = projection;
  return {
    modelId: entry.modelId,
    entryPath: entry.path,
    spatialEntityCount: spatialEntities.length,
    objectCount: objects.length,
    directContainedObjectCount,
    spatialObjectCount: containedObjectCount,
    containedObjectCount: directContainedObjectCount,
    resourceCount: [...resourceTypeCounts.values()].reduce(
      (sum, count) => sum + count,
      0,
    ),
    resourceTypeCounts: toTopTypeCounts(resourceTypeCounts),
    lengthUnit: lengthUnit.name,
    lengthUnitScaleToMetres: lengthUnit.scaleToMetres,
    propertyValueCount,
    quantityValueCount,
    // 这里只计实际提前读取的代理分类字段，详细属性仍延迟加载。
    objectsWithProperties: identityProperties.size,
    objectsWithMaterials: 0,
  };
}

export function parseIfcModel(
  entry: IfcEntry,
  text: string,
  sourceBytes?: number,
  observer?: IfcStepScanObserver,
  eagerPropertyNames: readonly string[] = [],
): ParsedIfcModel {
  return parseModelText(entry, text, sourceBytes, observer, eagerPropertyNames);
}

/** Segments are consecutive decoded text, split only between complete STEP statements. */
export function parseIfcModelSegments(
  entry: IfcEntry,
  segments: readonly string[],
  sourceBytes?: number,
  observer?: IfcStepScanObserver,
  eagerPropertyNames: readonly string[] = [],
): ParsedIfcModel {
  return parseModelText(
    entry,
    new IfcStepSegments(segments),
    sourceBytes,
    observer,
    eagerPropertyNames,
  );
}

function parseModelText(
  entry: IfcEntry,
  text: IfcModelText,
  sourceBytes: number | undefined,
  observer: IfcStepScanObserver | undefined,
  eagerPropertyNames: readonly string[],
): ParsedIfcModel {
  const parseStarted = performance.now();
  const records = scanModelRecords(entry, text, sourceBytes, observer);
  const properties = readModelProperties(text, records, eagerPropertyNames);
  const projection = projectModelGraph(
    entry,
    records,
    properties.identityProperties,
  );
  const profile = modelScanProfile(
    entry,
    sourceBytes ?? text.length,
    parseStarted,
    records,
    properties,
    projection,
  );
  return {
    summary: modelScanSummary(entry, records, properties, projection),
    spatialEntities: projection.spatialEntities,
    objects: projection.objects,
    profile,
  };
}

function isIfcUnitEntityType(ifcType: string): boolean {
  return (
    ifcType === "IFCUNITASSIGNMENT" ||
    ifcType === "IFCSIUNIT" ||
    ifcType === "IFCCONVERSIONBASEDUNIT" ||
    ifcType === "IFCMEASUREWITHUNIT"
  );
}

function addRelationReference(
  map: Map<number, number[]>,
  childId: number | null,
  parentId: number | null,
  spatialRelationIds: Set<number>,
): void {
  if (childId == null || parentId == null) return;
  const values = map.get(childId) ?? [];
  if (!values.includes(parentId)) values.push(parentId);
  map.set(childId, values);
  spatialRelationIds.add(childId);
  spatialRelationIds.add(parentId);
}

/**
 * 首遍只保存空间/导航候选、关系和单位。关系引用的自定义对象可能在
 * 首遍尚未满足产品白名单，随后以 expressId 定向补齐，不会把资源实体
 * 全量带入内存。
 */
function selectModelRecords(text: IfcModelText) {
  const placementCandidates =
    typeof text === "string"
      ? new Map<number, number>()
      : new IfcPlacementOffsets();
  const retained: RawIfcEntity[] = [];
  // STEP repeats the same resource types millions of times. Use the per-type
  // counter to share the classification and placement decision across records.
  const types = new Map<
    string,
    { count: number; retain: boolean; placementCode: number }
  >();
  const rawEntityCount = scanModelText(
    text,
    (expressId, ifcType, bodyStart, bodyEnd) => {
      let type = types.get(ifcType);
      if (!type) {
        type = {
          count: 0,
          retain:
            SPATIAL_TYPES.has(ifcType) ||
            isIfcNavigationObjectType(ifcType) ||
            isIfcUnitEntityType(ifcType) ||
            ifcType.startsWith("IFCREL"),
          placementCode: PLACEMENT_TYPE_CODE[ifcType] ?? 0,
        };
        types.set(ifcType, type);
      }
      type.count++;
      if (type.placementCode)
        placementCandidates.set(expressId, bodyStart * 8 + type.placementCode);
      if (type.retain)
        retained.push(
          materializeModelEntity(text, {
            expressId,
            ifcType,
            bodyStart,
            bodyEnd,
          }),
        );
    },
  );
  const totalTypeCounts = new Map(
    [...types].map(([type, { count }]) => [type, count]),
  );
  return { retained, placementCandidates, rawEntityCount, totalTypeCounts };
}

function createRelationFacts() {
  const selectedById = new Map<number, RawIfcEntity>();
  const relationships: RawIfcEntity[] = [];
  const relationshipRefsById = new Map<number, number[]>();
  const spatialRelationRefsById = new Map<
    number,
    { parentId: number | null; relatedIds: number[] }
  >();
  const spatialContainedIds = new Set<number>();
  const hostObjectIdsByChildId = new Map<number, number[]>();
  const boundarySpaceIdsByObjectId = new Map<number, number[]>();
  const spatialRelationIds = new Set<number>();
  const referencedIds = new Set<number>();
  return {
    selectedById,
    relationships,
    relationshipRefsById,
    spatialRelationRefsById,
    spatialContainedIds,
    hostObjectIdsByChildId,
    boundarySpaceIdsByObjectId,
    spatialRelationIds,
    referencedIds,
  };
}

function indexSpatialRelation(
  record: RawIfcEntity,
  facts: ReturnType<typeof createRelationFacts>,
) {
  const {
    spatialRelationRefsById,
    spatialContainedIds,
    hostObjectIdsByChildId,
    boundarySpaceIdsByObjectId,
    spatialRelationIds,
  } = facts;
  if (
    record.ifcType === "IFCRELCONTAINEDINSPATIALSTRUCTURE" ||
    record.ifcType === "IFCRELREFERENCEDINSPATIALSTRUCTURE"
  ) {
    const relatedIds = parseRefs(record.args[4]);
    spatialRelationRefsById.set(record.expressId, {
      parentId: parseRef(record.args[5]),
      relatedIds,
    });
    for (const id of relatedIds) spatialContainedIds.add(id);
  } else if (
    record.ifcType === "IFCRELAGGREGATES" ||
    record.ifcType === "IFCRELNESTS" ||
    record.ifcType === "IFCRELDECOMPOSES"
  ) {
    spatialRelationRefsById.set(record.expressId, {
      parentId: parseRef(record.args[4]),
      relatedIds: parseRefs(record.args[5]),
    });
  } else if (
    record.ifcType === "IFCRELVOIDSELEMENT" ||
    record.ifcType === "IFCRELFILLSELEMENT"
  ) {
    addRelationReference(
      hostObjectIdsByChildId,
      parseRef(record.args[5]),
      parseRef(record.args[4]),
      spatialRelationIds,
    );
  } else if (record.ifcType === "IFCRELCONNECTSPORTTOELEMENT") {
    addRelationReference(
      hostObjectIdsByChildId,
      parseRef(record.args[4]),
      parseRef(record.args[5]),
      spatialRelationIds,
    );
  } else if (record.ifcType.startsWith("IFCRELSPACEBOUNDARY")) {
    // IFC2x3/IFC4 均将 RelatingSpace、RelatedBuildingElement 放在第 5/6 个参数。
    addRelationReference(
      boundarySpaceIdsByObjectId,
      parseRef(record.args[5]),
      parseRef(record.args[4]),
      spatialRelationIds,
    );
  }
}

function gatherRelationFacts(retained: readonly RawIfcEntity[]) {
  const facts = createRelationFacts();
  const { relationships, relationshipRefsById, referencedIds, selectedById } =
    facts;
  for (const record of retained) {
    if (record.ifcType.startsWith("IFCREL")) {
      relationships.push(record);
      const relationRefs = record.args.flatMap((arg) => parseRefs(arg));
      relationshipRefsById.set(record.expressId, relationRefs);
      // 只有会影响 Spatial Core 的关系才需要定向补扫关系目标。属性、材质、
      // 分类、类型和组关系的目标在启动阶段按需读取，不要把它们的数百万
      // property/value entity 引入救援集合。
      if (isIfcSpatialSemanticRelationship(record.ifcType)) {
        for (const id of relationRefs) referencedIds.add(id);
      }
      indexSpatialRelation(record, facts);
      continue;
    }
    selectedById.set(record.expressId, record);
  }

  return facts;
}

function scanIfcSemanticPass1(text: IfcModelText): SelectiveIfcScanResult {
  const { retained, placementCandidates, rawEntityCount, totalTypeCounts } =
    selectModelRecords(text);
  const {
    selectedById,
    relationships,
    relationshipRefsById,
    spatialRelationRefsById,
    spatialContainedIds,
    hostObjectIdsByChildId,
    boundarySpaceIdsByObjectId,
    spatialRelationIds,
    referencedIds,
  } = gatherRelationFacts(retained);
  // 关系引用可能指向厂商扩展的实体类型；定向二遍只取这些 express id。
  const rescueIds = new Set<number>(
    [...referencedIds].filter((id) => !selectedById.has(id)),
  );
  if (rescueIds.size > 0) {
    scanModelText(text, (expressId, ifcType, bodyStart, bodyEnd) => {
      if (rescueIds.has(expressId))
        selectedById.set(
          expressId,
          materializeModelEntity(text, {
            expressId,
            ifcType,
            bodyStart,
            bodyEnd,
          }),
        );
    });
  }

  const placementRoots = new Set<number>();
  for (const record of selectedById.values()) {
    if (
      SPATIAL_TYPES.has(record.ifcType) ||
      isIfcNavigationObjectType(record.ifcType)
    ) {
      const placementRef = parseRef(record.args[5]);
      if (placementRef != null) placementRoots.add(placementRef);
    }
  }
  return {
    selectedById,
    relationships,
    relationshipRefsById,
    spatialRelationRefsById,
    placementCandidates,
    rawEntityCount,
    totalTypeCounts,
    spatialContainedIds,
    hostObjectIdsByChildId,
    boundarySpaceIdsByObjectId,
    spatialRelationIds,
    placementRoots,
    propertyEntityCount: [...totalTypeCounts.entries()]
      .filter(([type]) => type.startsWith("IFCPROPERTY"))
      .reduce((sum, [, count]) => sum + count, 0),
    quantityEntityCount: [...totalTypeCounts.entries()]
      .filter(
        ([type]) =>
          type.startsWith("IFCQUANTITY") || type === "IFCELEMENTQUANTITY",
      )
      .reduce((sum, [, count]) => sum + count, 0),
    materialEntityCount: [...totalTypeCounts.entries()]
      .filter(([type]) => type.startsWith("IFCMATERIAL"))
      .reduce((sum, [, count]) => sum + count, 0),
    classificationEntityCount: [...totalTypeCounts.entries()]
      .filter(([type]) => type.startsWith("IFCCLASSIFICATION"))
      .reduce((sum, [, count]) => sum + count, 0),
  };
}

/**
 * 只扫描 placement 引用闭包。因 STEP 允许父 placement 出现在子记录之前，
 * 需要在新增引用后继续消费队列；每个 ID 最多 materialize 一次。使用显式
 * 队列而不是固定轮数上限，避免深层（或厂商扩展）placement 链被截断；
 * `closure` 同时也负责打断循环引用。
 */
function collectIfcPlacementClosure(
  text: IfcModelText,
  roots: Set<number>,
  candidates: SelectiveIfcScanResult["placementCandidates"],
): Map<number, RawIfcEntity> {
  const wanted = new Set<number>(roots);
  const closure = new Map<number, RawIfcEntity>();
  const pending = [...wanted];
  for (let cursor = 0; cursor < pending.length; cursor++) {
    const id = pending[cursor];
    if (closure.has(id)) continue;
    const encoded = candidates.get(id);
    if (encoded == null) continue;
    const candidate = decodePlacementCandidate(id, encoded);
    const record = materializeModelEntity(text, candidate);
    closure.set(record.expressId, record);
    for (const ref of placementReferenceIds(record)) {
      if (wanted.has(ref)) continue;
      wanted.add(ref);
      pending.push(ref);
    }
  }
  return closure;
}

/**
 * placement 候选数量可能达到百万级。候选只需保存 bodyStart 和五种实体类型，
 * 用一个安全整数编码即可避免为每个候选分配 ScannedIfcEntity 对象；真正进入
 * 引用闭包的记录才在 collectIfcPlacementClosure 中物化。
 */
const PLACEMENT_TYPE_CODE: Readonly<Record<string, number>> = {
  IFCLOCALPLACEMENT: 1,
  IFCAXIS2PLACEMENT3D: 2,
  IFCAXIS2PLACEMENT2D: 3,
  IFCCARTESIANPOINT: 4,
  IFCDIRECTION: 5,
};

const PLACEMENT_TYPE_BY_CODE: Readonly<Record<number, string>> = {
  1: "IFCLOCALPLACEMENT",
  2: "IFCAXIS2PLACEMENT3D",
  3: "IFCAXIS2PLACEMENT2D",
  4: "IFCCARTESIANPOINT",
  5: "IFCDIRECTION",
};

function decodePlacementCandidate(
  expressId: number,
  encoded: number,
): ScannedIfcEntity {
  const typeCode = encoded % 8;
  return {
    expressId,
    ifcType: PLACEMENT_TYPE_BY_CODE[typeCode] ?? "IFCLOCALPLACEMENT",
    bodyStart: Math.floor(encoded / 8),
    // bodyEnd is deliberately resolved lazily only for closure members.
    bodyEnd: -1,
  };
}

function isIfcSpatialSemanticRelationship(ifcType: string): boolean {
  return (
    ifcType === "IFCRELAGGREGATES" ||
    ifcType === "IFCRELNESTS" ||
    ifcType === "IFCRELDECOMPOSES" ||
    ifcType === "IFCRELCONTAINEDINSPATIALSTRUCTURE" ||
    ifcType === "IFCRELREFERENCEDINSPATIALSTRUCTURE" ||
    ifcType === "IFCRELVOIDSELEMENT" ||
    ifcType === "IFCRELFILLSELEMENT" ||
    ifcType === "IFCRELCONNECTSPORTTOELEMENT" ||
    ifcType.startsWith("IFCRELSPACEBOUNDARY")
  );
}

function placementReferenceIds(record: RawIfcEntity): number[] {
  if (
    record.ifcType === "IFCLOCALPLACEMENT" ||
    record.ifcType === "IFCAXIS2PLACEMENT3D" ||
    record.ifcType === "IFCAXIS2PLACEMENT2D"
  ) {
    return record.args.flatMap((arg) => parseRefs(arg));
  }
  return [];
}

function countPlacementCandidates(
  totalTypeCounts: Map<string, number>,
): number {
  return [
    "IFCLOCALPLACEMENT",
    "IFCAXIS2PLACEMENT3D",
    "IFCAXIS2PLACEMENT2D",
    "IFCCARTESIANPOINT",
    "IFCDIRECTION",
  ].reduce((sum, type) => sum + (totalTypeCounts.get(type) ?? 0), 0);
}

/** Only object-linked proxy classification fields are eager. Full property
 * sets remain deferred; neither file names nor unrelated Psets imply identity. */
type Link = { product: number; applicability: "instance" | "type" };

function propertyRelations(
  products: RawIfcEntity[],
  relationships: RawIfcEntity[],
  propertyNames: readonly string[],
) {
  const targets = new Set(
    products
      .filter(
        (p) =>
          propertyNames.length > 0 || p.ifcType === "IFCBUILDINGELEMENTPROXY",
      )
      .map((p) => p.expressId),
  );
  const links = new Map<number, Link[]>(),
    typeLinks = new Map<number, number[]>();
  const link = (
    pset: number,
    ids: number[],
    applicability: Link["applicability"],
  ) =>
    links.set(pset, [
      ...(links.get(pset) ?? []),
      ...ids.map((product) => ({ product, applicability })),
    ]);
  for (const rel of relationships)
    if (rel.ifcType === "IFCRELDEFINESBYPROPERTIES") {
      const ids = parseRefs(rel.args[4]).filter((id) => targets.has(id)),
        pset = parseRef(rel.args[5]);
      if (ids.length && pset != null) link(pset, ids, "instance");
    } else if (propertyNames.length && rel.ifcType === "IFCRELDEFINESBYTYPE") {
      const ids = parseRefs(rel.args[4]).filter((id) => targets.has(id)),
        type = parseRef(rel.args[5]);
      if (ids.length && type != null)
        typeLinks.set(type, [...(typeLinks.get(type) ?? []), ...ids]);
    }
  return { links, typeLinks, link };
}

function selectPropertyCandidates(
  text: IfcModelText,
  products: RawIfcEntity[],
  propertyNames: readonly string[],
  relations: ReturnType<typeof propertyRelations>,
) {
  const { links, typeLinks } = relations;
  const keys = new Set([
    ...propertyNames.map((name) => name.toUpperCase()),
    "CATEGORY",
    "类别",
    "类别(CATEGORY)",
  ]);
  const typeRecords = new Map(
    products
      .filter((record) => typeLinks.has(record.expressId))
      .map((record) => [record.expressId, record]),
  );
  const setCandidates = new Map<number, ScannedIfcEntity>();
  const valueCandidates: Array<{ entity: ScannedIfcEntity; name: string }> = [];
  const nameToken = /\s*('(?:[^']|'')*')\s*(?=,|\))/y;
  // STEP references can point forward or backward. Gather offsets in one pass,
  // then materialize only the Psets and named values reached by the links.
  scanModelText(text, (expressId, ifcType, bodyStart, bodyEnd) => {
    if (typeLinks.has(expressId) && !typeRecords.has(expressId)) {
      typeRecords.set(
        expressId,
        materializeModelEntity(text, {
          expressId,
          ifcType,
          bodyStart,
          bodyEnd,
        }),
      );
    }
    if (
      ifcType === "IFCPROPERTYSET" &&
      (typeLinks.size || links.has(expressId))
    ) {
      setCandidates.set(expressId, { expressId, ifcType, bodyStart, bodyEnd });
    }
    if (ifcType === "IFCPROPERTYSINGLEVALUE") {
      const name = parseString(
        matchModelToken(text, nameToken, bodyStart)?.[1],
      );
      if (keys.has(name.toUpperCase())) {
        valueCandidates.push({
          entity: { expressId, ifcType, bodyStart, bodyEnd },
          name,
        });
      }
    }
  });
  return { typeRecords, setCandidates, valueCandidates };
}

function publishPropertySets(
  text: IfcModelText,
  candidates: ReturnType<typeof selectPropertyCandidates>,
  links: Map<number, Link[]>,
  result: Map<number, IfcPropertyGroup[]>,
) {
  const { setCandidates, valueCandidates } = candidates;
  const sets = new Map<number, { name: string; refs: number[] }>(),
    wanted = new Set<number>();
  for (const [id, candidate] of setCandidates) {
    if (!links.has(id)) continue;
    const record = materializeModelEntity(text, candidate);
    const refs = parseRefs(record.args[4]);
    sets.set(id, { name: parseString(record.args[2]), refs });
    refs.forEach((ref) => wanted.add(ref));
  }
  const values = new Map<number, IfcPropertyValue>();
  for (const { entity, name } of valueCandidates) {
    if (!wanted.has(entity.expressId)) continue;
    const record = materializeModelEntity(text, entity);
    const nominal = record.args[2]?.match(/^(IFC\w+)\((.*)\)$/i);
    const raw = nominal?.[2] ?? record.args[2] ?? "";
    const value =
      parseString(raw) ||
      (/^[+-]?\d+(?:\.\d*)?$/.test(raw)
        ? raw
        : /^\.[A-Z_]+\.$/i.test(raw)
          ? raw.slice(1, -1)
          : "");
    if (value)
      values.set(entity.expressId, {
        name,
        value,
        ...(nominal ? { dataType: nominal[1] } : {}),
      });
  }
  for (const [id, record] of sets) {
    const selected = record.refs.flatMap((key) =>
      values.has(key) ? [values.get(key)!] : [],
    );
    if (!selected.length) continue;
    for (const { product, applicability } of links.get(id)!) {
      const groups = result.get(product) ?? [];
      groups.push({
        id,
        name: record.name,
        kind: "property",
        applicability,
        values: selected,
        truncated: true,
      });
      result.set(product, groups);
    }
  }
}

function collectProxyIdentityProperties(
  text: IfcModelText,
  products: RawIfcEntity[],
  relationships: RawIfcEntity[],
  propertyNames: readonly string[] = [],
): Map<number, IfcPropertyGroup[]> {
  const relations = propertyRelations(products, relationships, propertyNames);
  const { links, typeLinks, link } = relations;
  const result = new Map<number, IfcPropertyGroup[]>();
  if (!links.size && !typeLinks.size) return result;

  const candidates = selectPropertyCandidates(
    text,
    products,
    propertyNames,
    relations,
  );
  const { typeRecords } = candidates;
  for (const [id, type] of typeRecords) {
    const ids = typeLinks.get(id)!;
    parseRefs(type.args[5]).forEach((pset) => link(pset, ids, "type"));
    const predefined =
      type.args[type.args.length - 1]?.match(/^\.([A-Z_]+)\.$/i)?.[1];
    if (predefined && !["NOTDEFINED", "USERDEFINED"].includes(predefined))
      for (const product of ids) {
        const groups = result.get(product) ?? [];
        groups.push({
          id,
          name: parseString(type.args[2]) || type.ifcType,
          kind: "property",
          applicability: "type",
          truncated: true,
          values: [
            { name: "IFC.PredefinedType", value: predefined, dataType: "enum" },
          ],
        });
        result.set(product, groups);
      }
  }
  if (!links.size) return result;
  publishPropertySets(text, candidates, links, result);
  return result;
}

function displayIfcName(
  ifcType: string,
  args: string[],
  expressId: number,
): string {
  // IfcObject 的 Name 经常由导出器写成 "--"；此时优先使用
  // LongName/Tag/ObjectType/Description，避免左树出现成百上千个同名行。
  const name = parseString(args[2]);
  const candidates = SPATIAL_TYPES.has(ifcType)
    ? [name, parseString(args[7]), parseString(args[4]), parseString(args[3])]
    : [name, parseString(args[3]), parseString(args[7]), parseString(args[4])];
  const meaningful = candidates.find((value) => !isIfcPlaceholder(value));
  return meaningful ? shortenIfcLabel(meaningful) : `${ifcType} #${expressId}`;
}

function ifcSpatialMetadata(
  args: string[],
): Pick<
  IfcSpatialNode,
  | "description"
  | "objectType"
  | "longName"
  | "compositionType"
  | "placementRef"
  | "representationRef"
  | "geometryStatus"
> {
  const description = meaningfulIfcString(parseString(args[3]));
  const objectType = meaningfulIfcString(parseString(args[4]));
  const longName = meaningfulIfcString(parseString(args[7]));
  const compositionType = meaningfulIfcEnum(args[8]);
  const placement = parseRef(args[5]);
  const representation = parseRefs(args[6])[0];
  return {
    ...(description ? { description } : {}),
    ...(objectType ? { objectType } : {}),
    ...(longName ? { longName } : {}),
    ...(compositionType ? { compositionType } : {}),
    ...(placement != null ? { placementRef: `#${placement}` } : {}),
    ...(representation != null
      ? { representationRef: `#${representation}` }
      : {}),
    geometryStatus: representation != null ? "represented" : "unrepresented",
  };
}

function ifcObjectMetadata(
  args: string[],
  propertyGroups: IfcPropertyGroup[] | undefined,
  placementSummary: IfcPlacementSummary | undefined,
): Pick<
  IfcSpatialObject,
  | "description"
  | "objectType"
  | "tag"
  | "predefinedType"
  | "placementRef"
  | "placement"
  | "representationRef"
  | "geometryStatus"
  | "propertySets"
  | "propertySetNames"
  | "materials"
  | "classifications"
  | "typeName"
  | "groupNames"
> {
  const description = meaningfulIfcString(parseString(args[3]));
  const objectType = meaningfulIfcString(parseString(args[4]));
  const tag = meaningfulIfcString(parseString(args[7]));
  const predefinedType = meaningfulIfcEnum(args[args.length - 1]);
  const placementRef = parseRef(args[5]);
  const representationRef = parseRefs(args[6])[0];
  return {
    ...(description ? { description } : {}),
    ...(objectType ? { objectType } : {}),
    ...(tag ? { tag } : {}),
    ...(predefinedType ? { predefinedType } : {}),
    ...(placementRef != null ? { placementRef: `#${placementRef}` } : {}),
    ...(placementSummary ? { placement: placementSummary } : {}),
    ...(representationRef != null
      ? { representationRef: `#${representationRef}` }
      : {}),
    geometryStatus: representationRef != null ? "represented" : "unrepresented",
    ...(propertyGroups && propertyGroups.length > 0
      ? {
          propertySets: clonePropertyGroups(propertyGroups),
          propertySetNames: propertyGroups.map((group) => group.name),
        }
      : {}),
  };
}

function clonePropertyGroups(groups: IfcPropertyGroup[]): IfcPropertyGroup[] {
  return groups.map((group) => ({
    ...group,
    values: group.values.map((value) => ({ ...value })),
  }));
}

function spatialElevation(ifcType: string, args: string[]): number | null {
  switch (ifcType) {
    case "IFCBUILDINGSTOREY":
    case "IFCSPACE":
      return parseIfcNumber(args[9]);
    case "IFCSITE":
      return parseIfcNumber(args[11]);
    case "IFCBUILDING":
      return parseIfcNumber(args[9]);
    default:
      return null;
  }
}

function toTopTypeCounts(
  counts: Map<string, number>,
): Record<string, number> | undefined {
  if (counts.size === 0) return undefined;
  return Object.fromEntries(
    [...counts.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, 24),
  );
}

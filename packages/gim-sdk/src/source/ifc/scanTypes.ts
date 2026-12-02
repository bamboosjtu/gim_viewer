import type { RawIfcEntity } from "../../parser/ifcStep.js";
import type {
  IfcSpatialObject,
  IfcSpatialNode,
  SpatialModelSummary,
} from "../ifcSpatialTypes.js";
export interface IfcEntry {
  modelId: string;
  path: string;
}
export interface IfcStepScanObserver {
  onStepScan?: (profile: {
    modelId: string;
    entryPath: string;
    sourceBytes: number;
    rawEntityCount: number;
    stepScanMs: number;
    retainedEntityCount?: number;
    placementCandidateCount?: number;
    placementEntityCount?: number;
  }) => void;
}

/**
 * STEP 选择性扫描的中间结果。
 *
 * 注意：这里不保存非空间/导航实体的原始参数。关系记录仍需要保留，
 * 但属性、材质、分类、类型和组记录只计数，不进入长期对象图。
 */
export interface SelectiveIfcScanResult {
  selectedById: Map<number, RawIfcEntity>;
  relationships: RawIfcEntity[];
  /** 关系记录的引用在首遍解析一次，后续关系计数/建图复用，避免二次 regex 扫描。 */
  relationshipRefsById: Map<number, number[]>;
  /** 空间关系的 parent/related 列表在首遍解析一次，末阶段直接投影。 */
  spatialRelationRefsById: Map<
    number,
    { parentId: number | null; relatedIds: number[] }
  >;
  /** 所有 placement 候选只保存文本偏移，不物化参数；供闭包按 ID 取值。 */
  /** 编码后的 placement 候选（bodyStart + 类型），避免为数百万候选分配对象。 */
  placementCandidates: Pick<ReadonlyMap<number, number>, "get">;
  rawEntityCount: number;
  totalTypeCounts: Map<string, number>;
  spatialContainedIds: Set<number>;
  hostObjectIdsByChildId: Map<number, number[]>;
  boundarySpaceIdsByObjectId: Map<number, number[]>;
  spatialRelationIds: Set<number>;
  placementRoots: Set<number>;
  propertyEntityCount: number;
  quantityEntityCount: number;
  materialEntityCount: number;
  classificationEntityCount: number;
}

export interface ParsedIfcModel {
  summary: SpatialModelSummary;
  spatialEntities: IfcSpatialNode[];
  objects: IfcSpatialObject[];
  profile: IfcSpatialParseProfile;
}

/**
 * IFC Spatial Semantic 的可选诊断 profile。解析器仍保持纯函数/同步语义，
 * 只有调用方提供 observer 时才会消费这些计时与计数；不把诊断依赖反向
 * 引入 gim 层。
 */
export interface IfcSpatialParseProfile {
  modelId: string;
  entryPath: string;
  sourceBytes: number;
  totalMs: number;
  /** STEP 记录扫描耗时；仅选择性实体会构造 RawIfcEntity。 */
  stepScanMs: number;
  rawEntityCount: number;
  /** 仍驻留在语义索引中的实体（空间/导航/关系/单位/placement 闭包）。 */
  detailEntityCount: number;
  /** 选择性首遍保留的空间/导航/关系/单位实体数。 */
  retainedEntityCount?: number;
  placementEntityCount: number;
  /** 文件中 placement 候选总数，仅用于诊断，不代表长期驻留数量。 */
  placementCandidateCount?: number;
  placementDetailMs: number;
  /** 构建空间节点/构件对象耗时与数量。 */
  spatialEntityMs: number;
  spatialEntityCount: number;
  /** 属性、工程量、材料、分类仅保留扫描计数；启动 Spatial Core 不展开它们。 */
  propertyMs: number;
  propertyEntityCount: number;
  quantityEntityCount: number;
  propertyValueCount: number;
  quantityValueCount: number;
  materialEntityCount: number;
  classificationEntityCount: number;
  /** IFCREL* 关系扫描、对象分解/空间归属构建耗时与数量。 */
  relationshipMs: number;
  relationshipRecordCount: number;
  relationshipReferenceCount: number;
  /** 单模型语义 finalize（传播/汇总）耗时。 */
  finalizeMs: number;
  objectCount: number;
  containedObjectCount: number;
  parseError?: string;
}

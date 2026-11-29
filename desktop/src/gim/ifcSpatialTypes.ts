import {
  type SpatialEvidence,
  type SpatialConfidence,
  type SpatialPlacementKind,
  type SpatialUnlocatedReason,
  type SpatialModelSummary,
  type IfcSpatialNode,
  type IfcSpatialObject,
} from '@gim/gim-sdk/source';
import { type RawIfcEntity } from '@gim/gim-sdk/parser';

export interface SpatialAssetLink {
  cbmPath: string;
  ifcObjectKey: string | null;
  spatialKey: string | null;
  evidence: SpatialEvidence;
  confidence: SpatialConfidence;
  sourceIfcFile?: string;
  sourceIfcGuid?: string;
  /** FileDevRelation 中声明的来源设计/图纸名称（不等同于 IFC 模型）。 */
  sourceDesignNames?: string[];
  /** FileDevRelation 中声明的真实 IFC 文件；DGN 等非 IFC 来源不会写入此字段。 */
  sourceDesignFiles?: string[];
  transformMatrix?: number[];
  position?: [number, number, number];
  placementKind?: SpatialPlacementKind;
  unlocatedReason?: SpatialUnlocatedReason;
}

/** 只有坐标证据的资产按网格聚合，避免三千个对象挤在一个扁平分组里。 */
export interface SpatialPlacementBucket {
  key: string;
  gridSize: number;
  xIndex: number;
  yIndex: number;
  zIndex: number;
  links: SpatialAssetLink[];
  minPosition: [number, number, number];
  maxPosition: [number, number, number];
}

export interface SpatialCoverage {
  hasSpatialEntities: boolean;
  hasSpatialContainment: boolean;
  hasSpaces: boolean;
  directCbmIfcLinks: number;
  directCbmIfcLinkCoverage: number;
  spatiallyContainedCbmLinks: number;
  spatiallyContainedCbmCoverage: number;
  /** IFC 直接包含的构件数；containedObjectCount 还包括分解关系继承项。 */
  directContainedIfcObjects: number;
  /** 通过 IFC 对象分解关系继承到空间的构件数。 */
  decompositionInheritedIfcObjects: number;
  /** 通过开洞/端口等宿主关系继承到空间的构件数。 */
  hostInheritedIfcObjects: number;
  /** 通过 IFCRELSPACEBOUNDARY 关联到空间的构件数。 */
  boundaryContainedIfcObjects: number;
  /** 兼容旧调用方的继承总数：分解继承 + 宿主关系继承。 */
  inheritedContainedIfcObjects: number;
  placementOnlyAssets: number;
  unlocatedAssets: number;
  /** IFC GUID 命中，但 IFC 没有把该对象放进任何空间容器。 */
  confirmedWithoutSpatialContainer: number;
  /** IFC 产品/构件实体存在，但没有任何空间容器关系。 */
  uncontainedIfcObjects: number;
  /** 至少一个 CBM/DEV 节点带可解析的 4×4 变换矩阵。 */
  hasPlacementCoordinates: boolean;
  /** 有非零平移坐标的 CBM/DEV 节点数。 */
  positionedAssets: number;
  /** 只有单位/旋转矩阵、平移仍在原点的 CBM/DEV 节点数。 */
  identityPlacementAssets: number;
  /** 坐标推断对象被聚合成的网格分组数。 */
  placementGroups: number;
  confidence: 'confirmed' | 'partial' | 'inferred' | 'none';
}

export interface SubstationSpatialIndex {
  models: SpatialModelSummary[];
  nodes: IfcSpatialNode[];
  objects: IfcSpatialObject[];
  links: SpatialAssetLink[];
  rootNodeKeys: string[];
  coverage: SpatialCoverage;
  nodeByKey: Map<string, IfcSpatialNode>;
  objectByKey: Map<string, IfcSpatialObject>;
  linksBySpatialKey: Map<string, SpatialAssetLink[]>;
  linksByCbmPath: Map<string, SpatialAssetLink>;
  /** 一个 IFC 构件可能被多个 CBM 节点引用，必须保留一对多关系。 */
  linksByIfcObjectKey: Map<string, SpatialAssetLink[]>;
  placementGroups: SpatialPlacementBucket[];
  identityPlacementLinks: SpatialAssetLink[];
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
  spatialRelationRefsById: Map<number, { parentId: number | null; relatedIds: number[] }>;
  /** 所有 placement 候选只保存文本偏移，不物化参数；供闭包按 ID 取值。 */
  /** 编码后的 placement 候选（bodyStart + 类型），避免为数百万候选分配对象。 */
  placementCandidates: Map<number, number>;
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

export interface IfcSpatialReadProfile {
  modelId: string;
  entryPath: string;
  bytes: number;
  readMs: number;
  decodeMs: number;
  found: boolean;
  /** 文件存在但读取失败时保留错误；不会让单个 IFC 阻断其它模型。 */
  error?: string;
}

export interface SubstationSpatialIndexObserver {
  onModelRead?: (profile: IfcSpatialReadProfile) => void;
  /** STEP 选择性 scan 完成后触发；不会暴露全量 RawIfcEntity。 */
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
  onModelParsed?: (profile: IfcSpatialParseProfile) => void;
  onFinalize?: (profile: {
    durationMs: number;
    modelCount: number;
    spatialNodeCount: number;
    objectCount: number;
    linkCount: number;
    cbmLinkCount: number;
    uncontainedIfcObjects: number;
  }) => void;
}

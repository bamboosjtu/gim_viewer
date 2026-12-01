import {
  type SpatialEvidence,
  type SpatialConfidence,
  type SpatialPlacementKind,
  type SpatialUnlocatedReason,
  type SpatialModelSummary,
  type IfcSpatialNode,
  type IfcSpatialObject,
} from '@gim/gim-sdk/source';
import type { IfcSpatialParseProfile } from '@gim/gim-sdk/source';
export type { IfcSpatialParseProfile } from '@gim/gim-sdk/source';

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

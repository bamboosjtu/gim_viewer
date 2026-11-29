import { type IfcEntry, type CbmNode, type FileDevEntry } from './types.js';
import {
  type SpatialModelSummary,
  type IfcSpatialNode,
  type IfcSpatialObject,
} from '@gim/gim-sdk/source';
import {
  type SubstationSpatialIndexObserver,
  type SpatialAssetLink,
  type SubstationSpatialIndex,
  type SpatialCoverage,
} from './ifcSpatialTypes.js';
import { parseIfcModel } from './ifcModelScan.js';
import {
  buildFileDevRelationIndex,
  classifyPlacement,
  matrixToPosition,
  isAssetNode,
  resolveSourceDesign,
  collectCbmNodes,
  buildCbmPlacementMap,
  collectNodeObjectKeys,
  buildPlacementBuckets,
} from './spatialAssetIndex.js';
import { resolveIfcModelId } from './modelIdentity.js';
import { normalizeGuid, normalizeModelId, normalizePath } from './ifcSpatialKeys.js';
import { readIfcSpatialSource } from './ifcSpatialSourceReader.js';
export { decodeIfcString } from '@gim/gim-sdk/parser';
export type {
  SpatialKind,
  SpatialEvidence,
  SpatialConfidence,
  SpatialPlacementKind,
  IfcSpatialContainment,
  IfcSpatialRelationKind,
  IfcSpatialInheritanceKind,
  SpatialUnlocatedReason,
  IfcPropertyValue,
  IfcPropertyGroup,
  IfcPlacementSummary,
  IfcSpatialObject,
  IfcSpatialNode,
  SpatialModelSummary,
} from '@gim/gim-sdk/source';
export type { SpatialAssetLink } from './ifcSpatialTypes.js';
export type { SpatialPlacementBucket } from './ifcSpatialTypes.js';
export type { SpatialCoverage } from './ifcSpatialTypes.js';
export type { SubstationSpatialIndex } from './ifcSpatialTypes.js';
export type { IfcSpatialParseProfile } from './ifcSpatialTypes.js';
export type { IfcSpatialReadProfile } from './ifcSpatialTypes.js';
export type { SubstationSpatialIndexObserver } from './ifcSpatialTypes.js';

function emptySpatialModelSummary(entry: IfcEntry, parseError: string): SpatialModelSummary {
  return {
    modelId: entry.modelId,
    entryPath: entry.path,
    spatialEntityCount: 0,
    objectCount: 0,
    directContainedObjectCount: 0,
    spatialObjectCount: 0,
    containedObjectCount: 0,
    resourceCount: 0,
    propertyValueCount: 0,
    quantityValueCount: 0,
    objectsWithProperties: 0,
    objectsWithMaterials: 0,
    parseError,
  };
}

/**
 * 增量构建变电 IFC 空间索引。
 *
 * `addIfcModel` 只保留单个 IFC 的语义节点/对象，绝不保存原始文本；调用方
 * 可以在每次 await 读取后立即解析并释放字符串。跨模型关系和覆盖率在
 * `finalize` 中统一计算，保持原有索引结果不变。
 */
export class SubstationSpatialIndexBuilder {
  private readonly models: SpatialModelSummary[] = [];
  private readonly nodes: IfcSpatialNode[] = [];
  private readonly objects: IfcSpatialObject[] = [];
  private readonly entries: IfcEntry[] = [];

  constructor(
    private readonly cbmTree: CbmNode | null,
    private readonly fileDevRelations: FileDevEntry[] = [],
    private readonly observer?: SubstationSpatialIndexObserver,
    private readonly eagerPropertyNames: readonly string[] = [],
  ) {}

  addIfcModel(entry: IfcEntry, text: string | null, sourceBytes?: number): void {
    this.entries.push(entry);
    if (text == null) {
      this.models.push(emptySpatialModelSummary(entry, '无法读取 IFC 内容'));
      this.observer?.onModelParsed?.({
        modelId: entry.modelId,
        entryPath: entry.path,
        sourceBytes: sourceBytes ?? 0,
        totalMs: 0,
        stepScanMs: 0,
        rawEntityCount: 0,
        detailEntityCount: 0,
        placementEntityCount: 0,
        placementDetailMs: 0,
        spatialEntityMs: 0,
        spatialEntityCount: 0,
        propertyMs: 0,
        propertyEntityCount: 0,
        quantityEntityCount: 0,
        propertyValueCount: 0,
        quantityValueCount: 0,
        materialEntityCount: 0,
        classificationEntityCount: 0,
        relationshipMs: 0,
        relationshipRecordCount: 0,
        relationshipReferenceCount: 0,
        finalizeMs: 0,
        objectCount: 0,
        containedObjectCount: 0,
        parseError: '无法读取 IFC 内容',
      });
      return;
    }
    const parseStarted = performance.now();
    try {
      const parsed = parseIfcModel(
        entry,
        text,
        sourceBytes,
        this.observer,
        this.eagerPropertyNames,
      );
      this.models.push(parsed.summary);
      this.observer?.onModelParsed?.(parsed.profile);
      // 不使用 push(...largeArray)：BIMBase/Bentley IFC 中单文件实体可超过
      // JS 引擎的函数参数上限，会以 RangeError 静默丢掉整个模型。
      for (const node of parsed.spatialEntities) this.nodes.push(node);
      for (const object of parsed.objects) this.objects.push(object);
    } catch (error) {
      const parseError = error instanceof Error ? error.message : String(error);
      this.models.push(emptySpatialModelSummary(entry, parseError));
      this.observer?.onModelParsed?.({
        modelId: entry.modelId,
        entryPath: entry.path,
        sourceBytes: sourceBytes ?? text.length,
        totalMs: performance.now() - parseStarted,
        stepScanMs: 0,
        rawEntityCount: 0,
        detailEntityCount: 0,
        placementEntityCount: 0,
        placementDetailMs: 0,
        spatialEntityMs: 0,
        spatialEntityCount: 0,
        propertyMs: 0,
        propertyEntityCount: 0,
        quantityEntityCount: 0,
        propertyValueCount: 0,
        quantityValueCount: 0,
        materialEntityCount: 0,
        classificationEntityCount: 0,
        relationshipMs: 0,
        relationshipRecordCount: 0,
        relationshipReferenceCount: 0,
        finalizeMs: 0,
        objectCount: 0,
        containedObjectCount: 0,
        parseError,
      });
    }
  }

  private linkSourceAssets(
    cbmNodes: readonly CbmNode[],
    cbmPlacementByPath: ReadonlyMap<string, number[]>,
    objectByModelGuid: ReadonlyMap<string, IfcSpatialObject | null>,
  ) {
    const ifcEntries = this.entries;
    // 空间索引与几何加载必须使用同一条 CBM 变换链。真实 CBM 文件中的
    // F4System 通常已经写入父链累积矩阵；PARTINDEX 往往没有自己的矩阵，
    // DEV_SUBDEVICE 虚拟节点则只保存 SUBDEVICE 局部矩阵。若这里只读取
    // 当前节点，会把所有部件误报为“没有坐标”，造成空间导航大量缺项。
    const links: SpatialAssetLink[] = [];
    let directGuidCandidates = 0;
    let directGuidMatches = 0;
    let spatiallyContainedMatches = 0;
    let placementOnlyAssets = 0;
    let unlocatedAssets = 0;
    let confirmedWithoutSpatialContainer = 0;
    const linksByCbmPath = new Map<string, SpatialAssetLink>();
    const linksBySpatialKey = new Map<string, SpatialAssetLink[]>();
    const linksByIfcObjectKey = new Map<string, SpatialAssetLink[]>();
    const fileDevRelationIndex = buildFileDevRelationIndex(this.fileDevRelations);

    for (const cbm of cbmNodes) {
      const matrix = cbmPlacementByPath.get(cbm.path) ?? null;
      const hasPlacement = matrix != null;
      let link: SpatialAssetLink | null = null;

      if (cbm.ifcFile && cbm.ifcGuid) {
        directGuidCandidates++;
        const modelId =
          resolveIfcModelId(cbm.ifcFile, ifcEntries) ??
          (cbm.ifcFile.startsWith('ifc_') ? cbm.ifcFile : null);
        const guid = normalizeGuid(cbm.ifcGuid);
        const placementKind = matrix ? classifyPlacement(matrix) : undefined;
        // Compressed IFC GlobalId is case-sensitive (including its trailing $).
        // A missing/ambiguous object never falls through to another source model.
        const object = modelId
          ? objectByModelGuid.get(`${normalizeModelId(modelId)}:${guid}`)
          : undefined;
        if (object) {
          directGuidMatches++;
          if (object.spatialKey) spatiallyContainedMatches++;
          else confirmedWithoutSpatialContainer++;
          const objectSpatialEvidence =
            object.spatialContainment === 'boundary' ? 'ifc-boundary' : 'ifc-contained';
          link = {
            cbmPath: cbm.path,
            ifcObjectKey: object.key,
            spatialKey: object.spatialKey,
            evidence: object.spatialKey ? objectSpatialEvidence : 'ifc-guid',
            confidence: 'confirmed',
            sourceIfcFile: cbm.ifcFile,
            sourceIfcGuid: cbm.ifcGuid,
            ...(hasPlacement
              ? { transformMatrix: matrix, position: matrixToPosition(matrix) }
              : {}),
            ...(placementKind ? { placementKind } : {}),
            ...(object.spatialKey ? {} : { unlocatedReason: 'no-spatial-container' as const }),
          };
        } else {
          link = {
            cbmPath: cbm.path,
            ifcObjectKey: null,
            spatialKey: null,
            evidence: 'unresolved',
            confidence: 'unresolved',
            sourceIfcFile: cbm.ifcFile,
            sourceIfcGuid: cbm.ifcGuid,
            ...(hasPlacement
              ? { transformMatrix: matrix, position: matrixToPosition(matrix) }
              : {}),
            ...(placementKind ? { placementKind } : {}),
            unlocatedReason: 'ifc-guid-not-found',
          };
        }
      }

      if (!link && cbm.devPath) {
        if (hasPlacement) {
          placementOnlyAssets++;
          const placementKind = classifyPlacement(matrix);
          link = {
            cbmPath: cbm.path,
            ifcObjectKey: null,
            spatialKey: null,
            evidence: 'cbm-transform',
            confidence: 'inferred',
            transformMatrix: matrix,
            position: matrixToPosition(matrix),
            placementKind,
          };
        } else {
          link = {
            cbmPath: cbm.path,
            ifcObjectKey: null,
            spatialKey: null,
            evidence: 'unresolved',
            confidence: 'unresolved',
            unlocatedReason: 'no-transform',
          };
        }
      }

      // F4/PARTINDEX/DEV_SUBDEVICE 是用户可见资产，即使没有 IFC/DEV 引用也不能从导航消失。
      // 这类节点进入未关联分组，原因明确标记为 no-ifc-guid。
      if (!link && isAssetNode(cbm)) {
        link = {
          cbmPath: cbm.path,
          ifcObjectKey: null,
          spatialKey: null,
          evidence: 'unresolved',
          confidence: 'unresolved',
          unlocatedReason: 'no-ifc-guid',
        };
      }
      if (!link) continue;
      const sourceDesign = resolveSourceDesign(cbm.path, fileDevRelationIndex);
      if (sourceDesign.names.length > 0) link.sourceDesignNames = sourceDesign.names;
      if (sourceDesign.files.length > 0) link.sourceDesignFiles = sourceDesign.files;
      if (link.confidence === 'unresolved') unlocatedAssets++;
      links.push(link);
      linksByCbmPath.set(link.cbmPath, link);
      if (link.spatialKey) {
        const bucket = linksBySpatialKey.get(link.spatialKey) ?? [];
        bucket.push(link);
        linksBySpatialKey.set(link.spatialKey, bucket);
      }
      if (link.ifcObjectKey) {
        const bucket = linksByIfcObjectKey.get(link.ifcObjectKey) ?? [];
        bucket.push(link);
        linksByIfcObjectKey.set(link.ifcObjectKey, bucket);
      }
    }

    return {
      links,
      linksByCbmPath,
      linksBySpatialKey,
      linksByIfcObjectKey,
      directGuidCandidates,
      directGuidMatches,
      spatiallyContainedMatches,
      placementOnlyAssets,
      unlocatedAssets,
      confirmedWithoutSpatialContainer,
    };
  }

  finalize(): SubstationSpatialIndex {
    const finalizeStarted = performance.now();
    const { models, nodes, objects } = this;

    const nodeByKey = new Map(nodes.map((node) => [node.key, node]));
    const objectByKey = new Map(objects.map((object) => [object.key, object]));
    const objectByModelGuid = new Map<string, IfcSpatialObject | null>();
    for (const object of objects) {
      if (
        !object.globalId ||
        /^(IFCDISTRIBUTIONPORT|IFCOPENINGELEMENT|IFCOPENINGSTANDARDCASE|IFCVOIDINGFEATURE|IFCFEATUREELEMENTSUBTRACTION|IFCFEATUREELEMENTADDITION|IFCPROJECTIONELEMENT)$/.test(
          object.ifcType,
        )
      )
        continue;
      const key = `${normalizeModelId(object.modelId)}:${normalizeGuid(object.globalId)}`;
      objectByModelGuid.set(key, objectByModelGuid.has(key) ? null : object);
    }

    const cbmNodes = collectCbmNodes(this.cbmTree);
    const cbmPlacementByPath = buildCbmPlacementMap(this.cbmTree);
    const {
      links,
      linksByCbmPath,
      linksBySpatialKey,
      linksByIfcObjectKey,
      directGuidCandidates,
      directGuidMatches,
      spatiallyContainedMatches,
      placementOnlyAssets,
      unlocatedAssets,
      confirmedWithoutSpatialContainer,
    } = this.linkSourceAssets(cbmNodes, cbmPlacementByPath, objectByModelGuid);

    for (const node of nodes) {
      node.objectKeys = node.objectKeys.filter((key) => objectByKey.has(key));
      node.directObjectKeys = node.directObjectKeys.filter((key) => objectByKey.has(key));
      node.boundaryObjectKeys = node.boundaryObjectKeys.filter((key) => objectByKey.has(key));
      node.decompositionObjectKeys = node.decompositionObjectKeys.filter((key) =>
        objectByKey.has(key),
      );
      node.hostObjectKeys = node.hostObjectKeys.filter((key) => objectByKey.has(key));
    }

    const rootNodeKeys = nodes.filter((node) => node.parentKey == null).map((node) => node.key);
    const containedObjectCount = objects.filter((object) => object.spatialKeys.length > 0).length;
    // 关系类别必须从空间节点级集合统计，而不是从 object.spatialContainment
    // 这个“主空间”兼容字段统计。一个 IFC 构件可能在空间 A 直接包含、在
    // 空间 B 通过分解/宿主关系继承；只看主空间会把 B 的证据静默丢掉。
    const directContainedKeys = collectNodeObjectKeys(nodes, 'directObjectKeys');
    const decompositionInheritedKeys = collectNodeObjectKeys(nodes, 'decompositionObjectKeys');
    const hostInheritedKeys = collectNodeObjectKeys(nodes, 'hostObjectKeys');
    const boundaryContainedKeys = collectNodeObjectKeys(nodes, 'boundaryObjectKeys');
    const inheritedContainedKeys = new Set<string>([
      ...decompositionInheritedKeys,
      ...hostInheritedKeys,
    ]);
    const directContainedObjectCount = directContainedKeys.size;
    const decompositionInheritedObjectCount = decompositionInheritedKeys.size;
    const hostInheritedObjectCount = hostInheritedKeys.size;
    const boundaryContainedObjectCount = boundaryContainedKeys.size;
    const inheritedContainedObjectCount = inheritedContainedKeys.size;
    const uncontainedIfcObjects = objects.length - containedObjectCount;
    const positionedLinks = links.filter(
      (link) =>
        link.confidence === 'inferred' && link.placementKind === 'translated' && link.position,
    );
    const identityPlacementLinks = links.filter(
      (link) => link.confidence === 'inferred' && link.placementKind !== 'translated',
    );
    const placementGroups = buildPlacementBuckets(positionedLinks);
    const hasSpatialEntities = new Set(nodes.map((node) => node.kind)).size >= 2;
    const hasSpatialContainment = containedObjectCount > 0;
    const hasSpaces = nodes.some((node) => node.kind === 'space');
    const hasPlacementCoordinates = cbmPlacementByPath.size > 0;
    const coverageDenominator =
      directGuidCandidates || cbmNodes.filter((node) => node.devPath || node.ifcGuid).length;
    const spatialCoverage =
      coverageDenominator > 0 ? spatiallyContainedMatches / coverageDenominator : 0;
    const directCoverage = directGuidCandidates > 0 ? directGuidMatches / directGuidCandidates : 0;

    const confidence: SpatialCoverage['confidence'] =
      hasSpatialEntities && hasSpatialContainment
        ? directGuidMatches > 0 || placementOnlyAssets > 0
          ? 'partial'
          : 'confirmed'
        : placementOnlyAssets > 0
          ? 'inferred'
          : 'none';

    // Keep the summary useful for diagnostics without adding a second object graph.
    const modelStats = new Map(
      models.map((model) => [
        model.modelId,
        { objects: 0, spatial: 0, nodes: 0, direct: new Set<string>() },
      ]),
    );
    for (const object of objects) {
      const stats = modelStats.get(object.modelId);
      if (stats) {
        stats.objects++;
        if (object.spatialKeys.length) stats.spatial++;
      }
    }
    for (const node of nodes) {
      const stats = modelStats.get(node.modelId);
      if (stats) {
        stats.nodes++;
        for (const key of node.directObjectKeys) stats.direct.add(key);
      }
    }
    for (const model of models) {
      const stats = modelStats.get(model.modelId)!;
      model.objectCount = stats.objects;
      model.spatialObjectCount = stats.spatial;
      model.spatialEntityCount = stats.nodes;
      model.directContainedObjectCount = stats.direct.size;
      model.containedObjectCount = stats.direct.size;
    }

    const result = {
      models,
      nodes,
      objects,
      links,
      rootNodeKeys,
      coverage: {
        hasSpatialEntities,
        hasSpatialContainment,
        hasSpaces,
        directCbmIfcLinks: directGuidMatches,
        directCbmIfcLinkCoverage: directCoverage,
        spatiallyContainedCbmLinks: spatiallyContainedMatches,
        spatiallyContainedCbmCoverage: spatialCoverage,
        directContainedIfcObjects: directContainedObjectCount,
        decompositionInheritedIfcObjects: decompositionInheritedObjectCount,
        hostInheritedIfcObjects: hostInheritedObjectCount,
        boundaryContainedIfcObjects: boundaryContainedObjectCount,
        inheritedContainedIfcObjects: inheritedContainedObjectCount,
        placementOnlyAssets,
        unlocatedAssets,
        confirmedWithoutSpatialContainer,
        uncontainedIfcObjects,
        hasPlacementCoordinates,
        positionedAssets: positionedLinks.length,
        identityPlacementAssets: identityPlacementLinks.length,
        placementGroups: placementGroups.length,
        confidence,
      },
      nodeByKey,
      objectByKey,
      linksBySpatialKey,
      linksByCbmPath,
      linksByIfcObjectKey,
      placementGroups,
      identityPlacementLinks,
    };
    this.observer?.onFinalize?.({
      durationMs: performance.now() - finalizeStarted,
      modelCount: models.length,
      spatialNodeCount: nodes.length,
      objectCount: objects.length,
      linkCount: links.length,
      cbmLinkCount: links.filter((link) => link.ifcObjectKey != null || link.spatialKey != null)
        .length,
      uncontainedIfcObjects: result.coverage.uncontainedIfcObjects,
    });
    return result;
  }
}

/** 从解压后的文件集合构建空间索引。路径匹配大小写不敏感，兼容不同导出工具目录布局。 */
export async function buildSubstationSpatialIndexFromFiles(
  files: Map<string, File>,
  entries: IfcEntry[],
  cbmTree: CbmNode | null,
  fileDevRelations: FileDevEntry[] = [],
  observer?: SubstationSpatialIndexObserver,
  eagerPropertyNames: readonly string[] = [],
): Promise<SubstationSpatialIndex> {
  const byLowerPath = new Map<string, File>();
  for (const [path, file] of files) byLowerPath.set(normalizePath(path).toLowerCase(), file);
  const builder = new SubstationSpatialIndexBuilder(
    cbmTree,
    fileDevRelations,
    observer,
    eagerPropertyNames,
  );
  for (const entry of entries) {
    const file = byLowerPath.get(normalizePath(entry.path).toLowerCase());
    // Read and parse one model at a time; neither raw bytes nor decoded text
    // is retained after addIfcModel. The reader only exposes timing facts.
    const source = await readIfcSpatialSource(file);
    observer?.onModelRead?.({
      modelId: entry.modelId,
      entryPath: entry.path,
      bytes: source.sourceBytes,
      readMs: source.readMs,
      decodeMs: source.decodeMs,
      found: source.found,
      ...(source.error ? { error: source.error } : {}),
    });
    builder.addIfcModel(entry, source.text, source.sourceBytes);
  }
  return builder.finalize();
}

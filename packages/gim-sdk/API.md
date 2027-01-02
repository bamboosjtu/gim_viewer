# SDK API 清单

稳定入口按本页契约交付；实验入口面向已列出的宿主，升级须复核。类型与运行值按 TypeScript 导出符号分别登记，跨入口重名分别列出。

变更时在 `api-contracts.json` 登记符号与契约，再执行 `node api-surface.mjs --write`。构建会核对实际导出及本文。

## @gim/gim-sdk

### 能力命名空间

| 输入前提 | 输出与状态 | 单位 | 所有权 | 失败粒度 | 消费者 |
| --- | --- | --- | --- | --- | --- |
| 通过 ESM 根入口导入 | 七个与对应子路径一致的命名空间 | 无 | 包级只读绑定 | 导入时按包出口解析 | 独立 Node 和浏览器宿主 |

- 稳定 · 运行值　`engineering`、`geometry`、`parser`、`projection`、`semantic`、`source`、`sourceAdapter`

## @gim/gim-sdk/source

### 来源与引用

| 输入前提 | 输出与状态 | 单位 | 所有权 | 失败粒度 | 消费者 |
| --- | --- | --- | --- | --- | --- |
| 提供源内路径、原始字段或可按路径读取的 reader | 目录、引用候选、来源图与读取诊断 | 行号和来源地址，字段保留源单位 | 一次提取共享索引与文档；调用方持有快照 | 按来源记录，根不可用或取消时拒绝 | Desktop 工程 Worker、Validate CLI |

- 实验 · 运行值　`ENGINEERING_EVIDENCE_FIELDS`、`ENGINEERING_SOURCE_SCHEMA`、`ENGINEERING_SOURCE_VERSION`、`GIM_EMPTY_SENTINELS`、`MAX_EVIDENCE_RANGE_ENTRIES`、`ModelEvidenceProvider`、`RECOGNITION_FIELDS_FINGERPRINT`、`SourceConflictError`、`SourceDocuments`、`cbmRelationKind`、`checkEvidenceRange`、`collectSourceComposition`、`createEntryResolver`、`createIfcModelId`、`engineeringSourceRecords`、`getCaseInsensitiveKv`、`getFileEntryIndex`、`getFileEntryResolver`、`getFirstNonEmptyKv`、`ifcSourceRecords`、`isGimEmptyValue`、`isIfcFeatureSourceType`、`isIfcInternalDefinitionType`、`ifcRepresentationEvidence`、`isIfcNavigationObjectType`、`normalizeEntryPath`、`normalizeFilePath`、`normalizeIfcSpatialModelId`、`parseFamSections`、`parseFamSectionsWithDiagnostics`、`parseIfcModel`、`parseIfcModelSegments`、`parseSourceDocument`、`prepareFileEntryIndex`、`resolveBaseFamilyReference`、`resolveBaseFamilyReferences`、`resolveSubstationBusinessIdentity`、`sourceConflicts`、`sourceDiagnostic`、`sourceFields`、`sourceReferenceCandidates`、`sourceReferenceFields`、`sourceScalar`、`sourceScalarProperties`
- 实验 · 类型　`CbmOccurrence`、`EngineeringSources`、`EntryIndex`、`EntryResolver`、`FamDocument`、`FamParseDiagnostics`、`FamSourceProperty`、`GimKv`、`IfcPlacementSummary`、`IfcPropertyGroup`、`IfcPropertyValue`、`IfcSpatialContainment`、`IfcSpatialInheritanceKind`、`IfcSpatialNode`、`IfcSpatialObject`、`IfcSpatialParseProfile`、`IfcSpatialRelationKind`、`SourceDiagnostic`、`SourceDocument`、`SourceField`、`SourceFileReader`、`SourceProperty`、`SourceRecord`、`SourceReference`、`SpatialConfidence`、`SpatialEvidence`、`SpatialKind`、`SpatialModelSummary`、`SpatialPlacementKind`、`SpatialUnlocatedReason`
- 稳定 · 运行值　`collectEngineeringSources`、`createEntryIndex`、`extractEngineeringSourceGraph`、`materializeEngineeringFamilies`、`parseFamDocument`
- 稳定 · 类型　`EngineeringSourceGraph`

## @gim/gim-sdk/semantic

### 实体与成员

| 输入前提 | 输出与状态 | 单位 | 所有权 | 失败粒度 | 消费者 |
| --- | --- | --- | --- | --- | --- |
| 同一工程范围内的识别证据和稳定来源身份 | 实体、成员、待归与诊断；assert 检查分区不变量 | 身份和枚举无物理单位 | 调用方持有语义快照 | 冲突按对象保留，分区不变量违反时抛错 | 工程导航和独立 SDK 宿主 |

- 实验 · 运行值　`bestBrowseClass`
- 实验 · 类型　`BrowseClass`、`BrowseHints`、`AttributePayload`、`AttributeValue`、`CompositionEvidence`、`EntityRelationship`、`EvidenceInventory`、`EvidencePage`、`EvidenceQuery`、`EvidenceRange`、`EvidenceRef`、`EvidenceStatus`、`EvidenceValue`、`ObjectEvidence`、`ObjectInterpretation`、`ObjectNameEvidence`、`PendingWhole`、`SourceAlias`、`SourceAttribute`、`SourceAttributeAssignment`、`SourceMeaning`、`SourceMembership`、`StandardClassEvidence`、`TermInterpretation`、`VocabularyObservation`、`WholeAlias`
- 稳定 · 运行值　`assertEngineeringPartition`、`normalizeEngineeringModel`
- 稳定 · 类型　`EngineeringEntity`、`EngineeringSnapshot`

## @gim/gim-sdk/geometry

### 几何编译与分析

| 输入前提 | 输出与状态 | 单位 | 所有权 | 失败粒度 | 消费者 |
| --- | --- | --- | --- | --- | --- |
| 原始解析结果、局部参数或指定格式字节；应用相应预算 | 局部模板、端口、范围覆盖、可用性与诊断 | 局部坐标默认毫米，变换按列主序；角度见具体参数类型 | 网格由结果持有，模板键只在结果内查找 | 按声明或来源分离非法、空、超限与部分可用 | Desktop DEV 编译器和 Worker |

- 实验 · 运行值　`COMPLEX_TAGS`、`DEFAULT_GEOMETRY_LIMITS`、`PROFILE_TAGS`、`STANDARD_PRIMITIVE_TAGS`、`aggregateGeometryBounds`、`analyzePrimitive`、`collectSourceGeometryOccurrences`、`curveCenterline`、`interpretXmlModPrimitive`、`isUsableAffineMatrix`、`modMeshTemplate`、`placeGeometryRange`、`queryXmlModBounds`、`sourceGeometryLocations`、`unionGeometryBounds`
- 实验 · 类型　`AnalysisGeometry`、`BoundsCoverage`、`BoundsPurpose`、`CanonicalPrimitive`、`CompiledGeometrySource`、`GeometryAvailability`、`GeometryBounds`、`GeometryCompileResult`、`GeometryDocumentCompileResult`、`GeometryInterpretationResult`、`GeometryLod`、`GeometryObjectResult`、`GeometryOccurrence`、`GeometryPort`、`GeometryQuality`、`GeometryTemplate`、`LinePointMm`、`LineSegments3D`、`LocalGeometryObject`、`MeshTemplate`、`NamedGeometryPort`、`Point3`、`SelectedPile`、`SelectedPileGroup`、`SelectedSolid`、`SourceGeometryOccurrence`、`StlCompileResult`、`StlFormat`、`WireEnd`、`WireLane`
- 稳定 · 运行值　`compileGeometrySource`、`compilePrimitive`、`compileStl`、`compileXmlModDocument`、`extractPhysicalOccurrences`、`queryGeometryRange`、`queryStlBounds`
- 稳定 · 类型　`GeometryCompileOptions`、`GeometryDiagnostic`、`GeometryInput`、`GeometryLimits`、`MeshData`、`SourceGeometryOccurrenceCatalog`

### Boolean 求值

| 输入前提 | 输出与状态 | 单位 | 所有权 | 失败粒度 | 消费者 |
| --- | --- | --- | --- | --- | --- |
| 不可变引用图、逐边矩阵和显式 backend | 有序操作数结果，空或带节点诊断的失败 | 局部毫米，列主序仿射矩阵 | 缓存随一次图与 backend 会话释放 | 按可见 root 或操作数诊断 | Desktop MOD LOD 编译 |

- 实验 · 运行值　`BooleanGraph`、`DetailedBooleanEvaluation`、`booleanFailure`、`outlinePartThresholdMm`、`visibleGeometryRoots`
- 实验 · 类型　`BooleanInput`、`BooleanNode`、`BooleanOperation`、`BooleanResult`、`GeometryBooleanBackend`、`OutlineLeaf`、`SyncBooleanBackend`

### 放置与转移

| 输入前提 | 输出与状态 | 单位 | 所有权 | 失败粒度 | 消费者 |
| --- | --- | --- | --- | --- | --- |
| 同一来源的模板、实例地址及外部变换 | 可转移批次、传输列表或地址查询 | 局部毫米与列主序变换 | retain 保留发送端，move 分离相关底层缓冲 | 非法放置按实例隔离 | Desktop、独立 Worker 消费者 |

- 实验 · 运行值　`RepresentationAddressIndex`、`composePlacement`、`identityPlacement`、`primitiveRepresentationQuality`
- 实验 · 类型　`DevRepresentationHint`、`GeometrySourceAddress`、`PlacedPart`、`SourceRepresentation`
- 稳定 · 运行值　`geometryTransferList`、`placeGeometrySource`
- 稳定 · 类型　`GeometryBatch`

### IFC 缓冲与坐标

| 输入前提 | 输出与状态 | 单位 | 所有权 | 失败粒度 | 消费者 |
| --- | --- | --- | --- | --- | --- |
| 带模型身份、坐标框架与单位说明的不可变 provider 缓冲 | 多 part 模板、放置、范围与诊断 | provider 顶点为米；中立网格为毫米；MetreBox 为米 | 调用方负责 WASM 生命周期和取得独立缓冲 | 坏 part 保留索引诊断，其余 part 可用 | Node IFC 适配器、Desktop 区域几何 |

- 实验 · 运行值　`ifcLocalMetreBox`、`ifcLodQuality`、`ifcProductAddress`、`ifcSourceRestoration`、`includeIfcMetreBox`、`queryIfcIndexRange`
- 实验 · 类型　`IfcCoordinateFrame`、`IfcMeshPart`、`IfcProductAddress`
- 稳定 · 运行值　`compileIfcObject`
- 稳定 · 类型　`IfcObjectInput`

### 线路选型与装配

| 输入前提 | 输出与状态 | 单位 | 所有权 | 失败粒度 | 消费者 |
| --- | --- | --- | --- | --- | --- |
| 线路记录及已选塔段、基础或导线参数 | 选定装配、端点或局部几何及诊断 | 局部几何毫米，测站地理角为度、标高为米 | 结果由调用方持有 | 按所选组件或跨段降级 | 线路地图和几何预览 |

- 实验 · 运行值　`compileLineSpan`、`compileSelectedLineAssembly`、`compileTowerSkeleton`、`localSurveyPoint`、`selectedFoundationParts`
- 实验 · 类型　`LineSpanInput`、`SelectedLineAssembly`、`SelectedTowerSection`、`SurveyFrame`、`SurveyPoint`、`TowerSkeletonSection`

## @gim/gim-sdk/engineering

### 来源表示绑定

| 输入前提 | 输出与状态 | 单位 | 所有权 | 失败粒度 | 消费者 |
| --- | --- | --- | --- | --- | --- |
| 同一工程的实体成员与有来源地址的几何表示 | 按来源和实体查询的表示及证据状态 | 沿用表示记录的单位 | 绑定索引引用原有实体和表示 | 歧义和缺失保留证据状态 | Desktop 选择、定位与加载 |

- 实验 · 运行值　`representationEvidenceState`
- 实验 · 类型　`DevRepresentationHint`、`RepresentationEvidenceState`、`RepresentationResolution`、`SourceRepresentation`
- 稳定 · 运行值　`EngineeringRepresentationIndex`

## @gim/gim-sdk/projection

### 只读投影

| 输入前提 | 输出与状态 | 单位 | 所有权 | 失败粒度 | 消费者 |
| --- | --- | --- | --- | --- | --- |
| 已建立的实体快照、来源声明和明确关联 | 导航、组成、清册、查询索引与展示元数据 | 标高及范围沿用各输入类型；名称为展示文本 | 调用方持有投影；实体及来源身份独立 | 按域保留未分类或缺少依据的条目 | 桌面工程树、属性与独立消费者 |

- 实验 · 运行值　`CATALOG_DISPLAY_CONTENT`、`COMPONENT_CATALOG`、`ENGINEERING_CATALOG_VERSION`、`ENGINEERING_CATEGORIES`、`ENGINEERING_CATEGORY_LABELS`、`ENGINEERING_COMPOSITION_VERSION`、`ENGINEERING_NAVIGATION_VERSION`、`EngineeringQuery`、`INVENTORY_TEMPLATE`、`INVENTORY_TEMPLATE_VERSION`、`LogicalAssemblyIndex`、`MODEL_CATALOG_CATEGORIES`、`SOURCE_TREE_TEMPLATE_VERSION`、`SYSTEM_PURPOSE_CONTENT`、`assignEngineeringComposition`、`buildingPaths`、`canonicalBuildingName`、`catalogLocation`、`catalogPathLabel`、`categoryLabel`、`classificationReasonLabel`、`collectCompositionEvidence`、`collectDeclaredCompositionContexts`、`componentDefinition`、`componentLabel`、`declaredEngineeringComposition`、`directoryDefinition`、`finalizeEngineeringComposition`、`inventoryNameTemplate`、`isRoomBuildingName`、`isStandaloneBuildingName`、`projectEngineeringSource`、`projectInventoryTemplate`、`recognitionCategory`、`supportTitle`
- 实验 · 类型　`CompositionAssignment`、`CompositionContextEvidence`、`CompositionDeclaration`、`CompositionGroup`、`CompositionNode`、`DeclaredSystemEvidence`、`EngineeringComposition`、`EngineeringInventory`、`EngineeringNavigationData`、`EngineeringSourceNode`、`InventoryNode`、`SemanticTree`、`SemanticTreeNode`、`SourceCompositionEvidence`、`SystemPurpose`
- 稳定 · 运行值　`engineeringQuery`、`projectEngineeringComposition`、`projectEngineeringNavigation`

## @gim/gim-sdk/parser

### 格式解析

| 输入前提 | 输出与状态 | 单位 | 所有权 | 失败粒度 | 消费者 |
| --- | --- | --- | --- | --- | --- |
| 按入口提供原始文本、字节、XML 适配器或记录 | 原始字段、记录、来源地址和解析诊断 | 保留源文档单位；偏移和行号按返回类型 | 调用方保留源文档，宿主提供 XML 解析器 | 按字段、实体或文档报告；受解析预算限制 | 来源图、几何编译及离线工具 |

- 实验 · 运行值　`GIM_EMPTY_SENTINELS`、`SourceMatrixDecoder`、`classifyLineMod`、`decodeIfcString`、`decodeIfcText`、`isGimEmptyValue`、`isUsableAffineMatrix`、`materializeIfcEntity`、`parseCbmDocument`、`parseCbmResult`、`parseDevResult`、`parseFamSections`、`parseFamSectionsWithDiagnostics`、`parseFileDevRelationText`、`parseHNumCommaRecord`、`parseKeyValue`、`parsePhmResult`、`parsePointLine`、`parsePowerlineModResult`、`parseSch`、`parseSectionKvRecord`、`parseXmlModEntityId`、`indexIfcStep`、`scanIfcEntityBoundaries`、`splitIfcArgs`
- 实验 · 类型　`CbmDocumentRecord`、`DocumentParseInfo`、`FamDocument`、`FamParseDiagnostics`、`FamSourceProperty`、`FileDevRelationDocument`、`FileDevRelationFormat`、`FileDevRelationRecord`、`MatrixEvidence`、`MatrixLayout`、`MatrixReadMode`、`SourceMatrixPolicy`、`ParseDiagnostic`、`ParseResult`、`ParseStatus`、`RawIfcEntity`、`RawPrimitiveSource`、`RawXmlModEntity`、`ScannedIfcEntity`、`ScannedIfcEntityCallback`、`SchEntry`、`SchEntryType`、`SldDocument`、`SldGroup`、`SldNode`、`SldUse`、`StdBay`、`StdConductingEquipment`、`StdDocument`、`StdGroup`、`StdNode`、`StdParameter`、`StdSubEquipment`、`StdSubstation`、`StdVoltageLevel`、`XmlAttribute`、`XmlDocument`、`XmlElement`、`XmlModDiagnostic`、`XmlModDocument`、`XmlModNode`、`XmlModReadContext`、`XmlParseAdapter`、`XmlPrimitiveMapper`
- 稳定 · 运行值　`parseCbmText`、`parseDev`、`parseFamDocument`、`parseLineMod`、`parsePhm`、`parseSld`、`parseStd`、`parseXmlModRoot`
- 稳定 · 类型　`RawXmlModDocument`

## @gim/gim-sdk/source-adapter

### 识别适配

| 输入前提 | 输出与状态 | 单位 | 所有权 | 失败粒度 | 消费者 |
| --- | --- | --- | --- | --- | --- |
| 源图、对象记录及其声明字段 | 绑定来源证据的对象输入或语义快照 | 字段沿用来源单位 | 复用来源与词典，调用方持有返回 DTO | 缺失与冲突按来源或对象记录 | Desktop 工程 Worker、Validate CLI |

- 实验 · 运行值　`ENGINEERING_EVIDENCE_FIELDS`、`ENGINEERING_RECOGNITION_VERSION`
- 实验 · 类型　`SourceProperty`、`SourceRecord`
- 稳定 · 运行值　`normalizeEngineeringSources`、`toObjectEvidence`

### 已识别对象清单

| 输入前提 | 输出与状态 | 单位 | 所有权 | 失败粒度 | 消费者 |
| --- | --- | --- | --- | --- | --- |
| 同一识别批次的工程语义快照与来源 | 实体、部件、归属、层级与属性来源地址 | 身份和来源地址无物理单位 | 保留快照的实体和成员身份，调用方持有只读结果 | 保留未确认类型、待归对象与来源读取诊断 | Desktop 校验入口及独立 Validate CLI |

- 实验 · 运行值　`engineeringInventory`

## 仅内部

未列入八个公开入口的源码模块均属内部。包括 Boolean 遍历与放置函数 `booleanPostorder`、`placeBooleanMesh` 和 IFC 局部缓冲转换 `localTemplate`。宿主使用对应的几何能力入口。

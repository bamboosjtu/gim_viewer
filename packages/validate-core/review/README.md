# v1 实体与规则核对记录

`entity-coverage-v1.json` 逐项登记项目索引版的 254 条记录（变电 184，架空线路 70）。几何分册含 1,725 行，属性分册含 4,374 行。记录以专业和页签连接两册，保留原目录行、分册行、两种键及出处。附录组和同名类型各占原有索引位置。

`entries[].geometry.records` 与 `attribute.records` 将相同证据和结论的分册行合列。`rows` 是可回查的工作表行号，`pdfPages` 是从 1 开始的 PDF 物理页。`ruleIds` 可在发布目录中检索。非空列表只表示列出的具体断言已发布，例如材料外形存在性只覆盖该行的一部分建模要求。

手工规则目录有 25 个定义，展开为 76 个类型与断言绑定，涉及 74 个分册行。原文定位包含 5,214 行字段级匹配、518 行表级匹配、352 行条款级匹配，以及 15 行专项核对。

补充目录 [attribute-coverage.json](../catalog/v1/attribute-coverage.json) 对 4,374 条属性与工程信息行逐项对账。66 行由手工目录登记，3,019 行有存在性、类型、数值列表、轴数、范围或明确枚举断言，263 行为范围说明、共享出处或明确属于其他子型的字段，1,026 行登记待复核所需证据。断言保留工作表、行号、原表及 PDF 页码。单位、组合关系、设计条件和外部基准沿原出处复核。报告在 `coverage.deferredAttributeRequirements` 登记本次涉及的待覆盖项数量与样例，存在覆盖缺口时按退出码 3 处理，确定违反仍优先返回 1。

共用工程信息按已确认类别分派。表 3 用于设备，表 9 用于材料。工程信息的宜填与选填标记分别处理。建筑物门的表 D.18 规则需要独立证明建筑物语境。间隔棒与防振锤按导体组真实引用和 DEV 型别选用表 B.18 至 B.21。模板口径范围与实例生产厂家读取各自的 FAM。表 B.18 允许无参数时取 0。

`deferred` 每条记录依次保存类型、页签、行号、待复核原因和证据说明。证据说明保留原字段与机器键、原表和 PDF 物理页、列标记、适用语境以及逐项所需证据。例如间隔棒接线点需核定表 B.18 的编号说明与示例，并提供模板 FAM 中相对于模型原点的坐标。护壁钢筋字段需要该基础的护壁设计或装配证据及实例 FAM。报告样例提供字段、原文位置和首项证据要求，完整所需证据可按页签和行号查询目录。

导地线以 A.22 的导体组 `WIRETYPE` 和已绑定 DEV 类型取证。按 A.26、A.29 分别读取 WIRE 实例和 DEV 模板的 FAM。基础从关联 MOD 的明确型式标记选择子型。通道地物复用现有 FAM 类型识别。变电部件按表 2 的词条和已确认父设备分派，使用部件自己的 FAM 或 IFC。原表明确列出长、宽、高等多轴单位时按轴数检查输入，每个数字沿原表单位解释。

表 B.49 的对象级交付条件通过已绑定工程身份的配置文件提供。`objectContexts[].conditions` 中的 `foundationLining`、`foundationAnchorBolts` 和 `foundationSlabRotated` 分别表示该基础有护壁、采用地脚螺栓或底板有旋转。缺少条件或明确来源冲突时保留待确认。表 B.27 的杆塔高及表 B.48 的一般钢筋强度等级已按原表同一单元行的跨行排版核实必填标记。

表 3 的极性用对象事实 `dcEquipment` 区分直流与其他设备，非直流设备填写该字段会产生 FAIL。补充柜类还须通过 `independentEquipment` 确认设备身份。表 B.85 和 B.86 各自绑定对应避雷器。附录 D 以表号、原文组标题和已识别实体确定字段归属，建筑物构件另核建筑语境。通用、产品两列均为横线的已核技术字段，只有该对象配置 `includeOptionalTechnicalAttributes` 为真时才校核已填值，缺值保持选填。

线路表 1、2 中已核定的物理设备按工程可达的 CBM → DEV 及 DEV → DEV 引用取证。表 A.29 的 DEVICETYPE 和 BASEFAMILY 决定模板类型与技术属性。表 B.69 按设施类型核定基底、墙顶及防撞桩截面字段，浆砌块石体积另需对象条件 `hasMortaredRubble`。

`referenceRows` 保存每一条范围说明、共表交叉引用和已核定的子型排除项。共享字段用页签及行号指向实际适用对象的分册行，目标行可以是已发布断言，也可以有待补证据。

跨行或跨列标签按专业分别在 `station-attribute-cells-v1.json`（121 行）和 `line-attribute-cells-v1.json`（40 行）登记工作表行、PDF 物理页、页内表格和行序号。用 `python packages/validate-core/review/verify_attribute_cells.py <变电建模规范PDF>` 可按实际网格核对字段、类型、单位和模型列。线路分册使用同一命令并加 `--line`。该本地检查使用 pdfplumber。

电子式电流互感器的交流、直流分表以对象条件 `dcEquipment` 的假值、真值分别选用。缺声明或冲突时保留待确认。经 SDK 确认且标准类型本身区分交直流的设备可直接提供这项事实。附录 D 的混凝土／钢梁柱需要 `buildingContext`、`steelOrConcreteMember` 及明确的 `steelMember` 布尔值。D.20 用 `gantryBeamOrColumn` 和 `gantryBeam` 区分构架梁柱。相反谓词仅在同一事实有明确布尔值时生效。零磁通分表需 `zeroFluxCT`，成套消弧线圈／接地变的整体字段需 `completeArcSuppressionAssembly`。

间隔棒表 B.18 的 `/layout` 断言检查接线点的编号和三维数值坐标。首编号冲突继续登记于同一分册行的待核记录。`partialRows` 是待核行上已发布的局部断言，行数对账时计入待核行一次。

变电表 2 的注释允许设备型部件按表 1 命名。对于这类部件，适配器核对 SDK 的标准设备类型、已确认的部件角色、直接装配父项及工程归属。父设备规则从子部件的 occurrence 和属性区段取值。快速接地、检修接地、中性点等专门用途保留独立的对象条件。发生同键分表重叠时，`conflictingRows` 给出待对照的其他页签及行号。

HGIS 整机的额定电流按表 B.30 接受单值及原表示例中的斜线双值。部件额定电流按各自出处检查。

同一数据包的 `supportingWorkbooks` 保留独立的变电属性信息和工程信息工作簿的逐行交叉索引。原表列可辨认时按表号和字段关联分册，条件、文本断行和辅助行保留各自坐标。可重建这份数据，供复核输入版本和规则覆盖。

```powershell
python packages/validate-core/review/compile_attribute_coverage.py research/validateCLI research/reference output/attribute-coverage.json --cache tmp/pdfs
```

| 原文核对层次 | 可以复核的内容 |
| --- | --- |
| field-located | 原文表段内定位到检查项，以及分册列出的机器键（有键时）。同页多表和无标题的跨页续表按表段检索 |
| table-located、clause-located | 定位到表或条款。细读行可为综合解释或复合部件，单字段映射仍须按原表复核 |
| reviewed-continuation、reviewed-clause、reviewed-correction | 针对无重复表题、英文小节标题或原始交叉引用冲突，记录人工对照后的物理页与具体说明 |

| decision | 处理依据 |
| --- | --- |
| catalog | 指向已复核且带正反例的发布断言。条件与复核提示的资格由规则的 reviewStatus 决定 |
| model-depth-mark、optional-value-contract | 原标记限定模型细度或允许选填，缺值不能仅据此认定违反。按该页签的字段另核类型、载体和单位 |
| subtype-or-common-clause、identity-unconfirmed | 共用条款、附录子型或样本补类尚需确认适用对象、父属或唯一来源。分册辅助键随原记录保留 |
| design-reference-needed、physical-binding-needed、geometry-fact-not-certified | 分别缺设计基准、实际部件/装配绑定、或该具体几何断言可观测且足够的源事实 |
| applicability-needed、attribute-carrier-needed | 还需落实配置条件或该字段的模板/实例、属性区段和完整性证明 |
| source-conflict、original-mark-blank、original-context-needed | 原表冲突、空白或上下文未核定。保留出处及原因 |

**规则复核中的例外。** 变电表 3 的共用工程名称按页下注释处理。六个样本补充柜类保留类型归属问题。二次屏柜与线路故障测量装置按原附录标题区分。线路表 B.10 的两项 application 均为复核提示，通用绝缘子串的 FAM 免填条件只作用于相应属性。铁路只检查连线端点，房屋才检查闭合区域。台阶基础在型式明确后按源阶数检查各阶 H/B/L。

模型细度与字段依据来自 11810.1 和 11810.2。11798.1（PDF 8–9）与 11798.2（PDF 9、17–18）用于复核设计阶段的适用语境。11809（PDF 14、16–17、26）用于复核文件身份、属性及挂点引用的载体。五份标准与三份工作簿的输入 SHA-256 均随核对记录保存。

**本地复核。** 在仓库根运行下列命令，路径指向开发者保有的工作簿和标准。脚本使用 Python、openpyxl 与 pypdf，只生成核对记录。发布规则由规则目录及其测试维护。

```powershell
python packages/validate-core/review/verify_sources.py --workbooks research/validateCLI --standards research/reference --cache tmp/pdfs --output output/review-coverage.json
```

CI 使用已登记的核对结果检查 254 个目录位置、两维行数、重复或漏行、规则 ID 及发布来源坐标。工程样本和标准原件仅用于本地复核。

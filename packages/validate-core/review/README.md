# v1 实体与规则核对记录

`entity-coverage-v1.json` 逐项登记项目索引版的 254 条记录（变电 184，架空线路 70）。几何分册含 1,725 行，属性分册含 4,374 行。记录以专业和页签连接两册，保留原目录行、分册行、两种键及出处。附录组和同名类型各占原有索引位置。

`entries[].geometry.records` 与 `attribute.records` 将相同证据和结论的分册行合列。`rows` 是可回查的工作表行号，`pdfPages` 是从 1 开始的 PDF 物理页。`ruleIds` 可在发布目录中检索。非空列表只表示列出的具体断言已发布，例如材料外形存在性只覆盖该行的一部分建模要求。

本次共有 25 个规则定义，展开为 76 个类型与断言绑定（已核实 72、条件规则 2、复核提示 2）。这些绑定对应 74 个不同的分册行、60 个页签。其余行的处理原因逐组保存在记录中。原文定位包含 5,214 行字段级匹配、518 行表级匹配、352 行条款级匹配，以及 15 行专项核对。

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

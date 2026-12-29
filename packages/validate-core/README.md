# Validate Core

`evaluatePresence` 接收已识别的工程实体、部件归属以及 FAM／IFC 原始属性证据。检查按实体类型、受检层级、所属设备和当前设计阶段分派。已启用属性存在且有值即通过，数值零和布尔假均有效。适用的必填属性未取得非空值时，统一记录为 `RULE_VIOLATION`。读取或解析不完整时保留来源诊断，其他适用来源的有效值仍然可以满足该项要求。按清册中的整体实体汇总，部件缺项归属整体；没有启用要求或所有必填属性均有值时，该实体通过。

每类型一份 [实体映射](catalog/v1/entities)，工作簿检查器核对条目和已提交的 `entity-coverage.json`。仅在维护属性映射时显式重新生成索引。桌面与离线命令使用属性存在性口径。[工作簿](../../docs/validateCLI/README.md) · [CLI](../validate-cli/README.md)

在本目录运行 `npm ci` 和 `npm test` 检查工作簿、映射、证据与判定。

变电组件由 [componentSelection](src/componentSelection.js) 一次生成执行清单和覆盖记录。[componentContext](src/componentContext.js) 解析整件内的直接父件和祖先类型，按显式条件匹配。[mechanismPreview](src/mechanismPreview.js) 仅复核未启用的产品属性，使用独立指纹。字段含义及启用边界见[部件覆盖与旁路试算](../../docs/validateCLI/README.md#部件覆盖与旁路试算)。

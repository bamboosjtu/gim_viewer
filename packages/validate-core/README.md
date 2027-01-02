# Validate Core

`evaluatePresence` 接收已识别的工程实体、部件归属以及 FAM／IFC 原始属性证据。检查按实体类型、受检层级、所属设备和当前设计阶段分派。只有启用条目确实适用、构件来源完整可读且能证实缺值，才生成 RULE_VIOLATION。零与布尔假有效。没有已证实违规的构件通过。按整件和部件各自的实际身份分组，保留所属关系和标准行号。

## 部件归属与适用条件

变电部件由 [componentSelection](src/componentSelection.js) 选择当前阶段启用的规则。`parentTypeId` 指所属整件。有直接父件、祖先或功能角色限制时，[componentContext](src/componentContext.js) 要求装配路径完整且同时符合所有条件。只检查整件归属的规则不依赖中间装配。属性取自部件本身，缺项仅归入该部件。

## 规则目录与测试

每类型一份 [实体映射](catalog/v1/entities)，工作簿检查器核对条目和已提交的 `entity-coverage.json`。仅在维护属性映射时显式重新生成索引。桌面与离线命令使用属性存在性口径。[工作簿](../../docs/validateCLI/README.md) · [CLI](../validate-cli/README.md)
在本目录运行 `npm ci` 和 `npm test` 检查工作簿、映射、证据与判定。

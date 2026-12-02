# Validate Core

`evaluatePresence` 接收已识别的工程实体、部件归属以及 FAM／IFC 原始属性证据。检查按实体类型、受检层级、所属设备和当前设计阶段分派。已启用属性存在且有值即通过，数值零和布尔假均有效。必填属性未取得非空值（包括属性来源不完整）即判为问题。按清册中的整体实体汇总，部件缺项归属整体；没有启用要求或所有必填属性均有值时，该实体通过。

每类型一份 [实体映射](catalog/v1/entities)，由工作簿检查器核对条目并生成 `entity-coverage.json`。数据包保留深度断言供专项开发验证。桌面与离线命令使用属性存在性口径。[工作簿](../../docs/validateCLI/README.md) · [CLI](../validate-cli/README.md)

专项深度取证复用同一套规则分派、上下文和证据查询。`evaluateProject` 提供逐规则观测结果，供专项分析。`evaluateEntityIssues` 将深度判定按工程实体归集，供 CLI 库生成同一 v1 报告。

在本目录运行 `npm ci` 和 `npm test` 检查工作簿、映射、证据与判定。

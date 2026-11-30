# Validate Core

`evaluatePresence` 接收已识别的工程实体、部件归属以及 FAM／IFC 原始属性证据。检查按实体类型、受检层级、所属设备和当前设计阶段分派。已启用属性存在且有值即通过，数值零和布尔假均有效。字段缺少或全为空白只有在对应来源完整时才计入缺项。结果按实体或部件保留缺失属性名称，来源缺口单列诊断，无适用检查的对象单列计数。

每类型一份 [实体映射](catalog/v1/entities)，由工作簿检查器核对条目并生成 `entity-coverage.json`。数据包保留深度断言供专项开发验证。桌面与离线命令使用属性存在性口径。[工作簿](../../docs/validateCLI/README.md) · [CLI](../validate-cli/README.md)

在本目录运行 `npm ci` 和 `npm test` 检查工作簿、映射、证据与判定。

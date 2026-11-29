# Validate Core

`evaluateProject` 接收含实体、来源引用、证据范围和诊断的只读工程快照。调用方传入交付配置和筛选条件。结果按目标层级、实体类型以及属性或几何维度分派。[包入口](src/index.js)

| 目录或模块 | 职责 |
| --- | --- |
| `catalog/v1/` | 登记规则、适用条件、出处和待补证据。发布检查会用生产检查器运行规则样例。[项目规则工作簿](../../docs/validateCLI/README.md) |
| `src/context.js`、`src/applicability.js` | 合并项目默认值、对象声明与交付条件，判定当前目标的适用性。 |
| `src/evidence.js`、`src/checks.js` | 按目标与载体取原始记录。缺项判定需要对应范围的完整性，几何断言使用规则指定的证据。 |
| `src/evaluate.js`、`src/identity.js` | 执行断言、关联诊断、生成稳定结果 ID，分别统计运行完成状态和工程质量。 |

在开发环境准备 Node 22 和 Python 3。在本目录执行 `npm ci` 和 `npm test` 可检查规则发布、目标身份、证据及判定。归档读取、命令参数、JSON／CSV 写出由 CLI 负责。桌面报告面板消费共享 JSON 契约。[Validate CLI](../validate-cli/README.md) · [桌面报告面板](../../docs/desktop/ui.md#校验报警)

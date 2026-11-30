# validateCLI

离线校验 GIM 并生成本地完整报告。开发环境使用 Node 22 与 Rust，先安装相邻共享包的锁定依赖。进入本目录执行以下命令。

```powershell
npm ci
npm run build
node dist/command.js --help
node dist/command.js station.gim --stage construction --out station-validation.json
node dist/command.js line.gim --stage preliminary --entity-type line:TOWER --dimension attribute --format csv --out towers.csv
```

构建产物包含当前操作系统的 Rust 归档读取器。设置 `VALIDATE_RELEASE=1` 可构建优化版读取器。`npm pack` 将 dist 打入本地 npm 包，安装后命令名为 `validateCLI`。JSON 报告可放在工程旁，文件名采用 `<工程文件主名>-validation.json`。

`--expected-sha256` 可绑定待校验的源文件身份；身份不符时返回退出码 2 并保留原报告。

内置范围为 `substation-basic` 和 `line-basic`，也能传入 v1 项目配置 JSON。可重复指定 `--entity-type` 或 `--dimension`。`local-issues` 保留工程路径、原始值和证据地址。报告走标准输出或指定文件，运行诊断走标准错误。

| 退出码 | 含义 |
| --- | --- |
| 0 | 完整运行，所选范围有通过项且无覆盖缺口 |
| 1 | 已发布报告包含确定的失败项 |
| 2 | 配置、输入、执行或输出失败 |
| 3 | 已发布报告有待确认、部分完成、覆盖缺口或无可判项 |

## 模块边界

| 模块 | 职责 |
| --- | --- |
| `src/readers/` | 启动当前平台的归档读取进程，核对版本、进程发布回执及 manifest，再从工作目录读取条目。[Node 端协议](src/readers/process.js) |
| `crates/gim-archive-reader/` | 复用 gim-native-core 解压 GIM，处理控制管道和临时清单发布。[Rust 端协议](../../crates/gim-archive-reader/src/protocol.rs) |
| `src/adapters/` | 将变电、线路和 IFC 的原始字段、引用、几何与局部覆盖组装为校验快照。离线 IFC 几何求值使用构建时随包复制的本地 WASM。 |
| `src/report.js`、`src/output.js` | 从同一次判定生成 local-issues JSON 或 CSV，处理退出码和文件发布。 |

规则执行与规则目录归 Validate Core。桌面工具栏可启动随包 CLI，在报告对话框中自动展示结果。[Validate Core](../validate-core/README.md) · [报告 Schema](../../contracts/validation-report-v1.schema.json) · [桌面面板](../../docs/desktop/ui.md#校验报告)

## 识别与取证

共享的实体识别提供对象类型、模板或部件归属、来源文件和 occurrence 地址。线路通过[实体识别入口](../powerline-core/src/entityIdentity.ts)取得塔位、导线与地物身份。变电按已确认的来源归属将 FAM、IFC 记录关联到实体。

校验器从工程文件读取原始事实。FAM 按物理行及区段保留字段和值；线路 MOD 按声明的节点和连线核对拓扑；IFC 独立读取 STEP 字段、属性关系以及本地 web-ifc 返回的分件与放置。浏览器可自行采用默认值和预览几何。规则只使用本次离线取证结果。[FAM](src/adapters/familyEvidence.js) · [MOD](src/adapters/modEvidence.js) · [STEP](src/adapters/ifc/stepRecords.js) · [IFC 表示](src/adapters/ifc/shapeEvidence.js)

校验依据只选初步设计（`preliminary`，默认）或施工图设计（`construction`）。变电站建模规范第 4.3 条与架空输电线路建模规范第 4.9 条分别规定，两阶段按通用模型与产品模型的深度执行。工程专业决定变电或线路规则集；指定的交付配置必须与工程匹配。装配、冻结及选填条件仍按具体要求与证据判断。

V2 JSON 使用 `failedEntities` 输出不通过实体、问题及引用到的原始证据。通过实体仅计数。CSV 每行一个问题，保留实体身份和证据地址。Viewer 可导入 V1 历史报告。退出码依次处理启动或输入失败 2、任务部分执行 3、完整执行且有不通过实体 1、完整执行且全部通过 0。

实体统计与 Viewer 使用同一份归一化工程整体。部件和模板的适用问题归入所属整体或关联实例，明细通过 `subject` 保留检查对象。问题列表可用 `modelHierarchy` 和 `identity.modelGroupIds` 还原 GIM 的分支路径。

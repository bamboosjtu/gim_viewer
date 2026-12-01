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
| 0 | 清册完整，所有实体通过 |
| 1 | 清册完整，存在问题实体 |
| 2 | 配置、输入、执行或输出失败 |
| 3 | 实体清单不完整，已发布部分报告 |

## 模块边界

| 模块 | 职责 |
| --- | --- |
| `src/readers/` | 启动当前平台的归档读取进程，核对版本、进程发布回执及 manifest，再从工作目录读取条目。[Node 端协议](src/readers/process.js) |
| `crates/gim-archive-reader/` | 复用 gim-native-core 解压 GIM，处理控制管道和临时清单发布。[Rust 端协议](../../crates/gim-archive-reader/src/protocol.rs) |
| `src/adapters/` | 将变电、线路和 IFC 的原始字段、引用、几何与局部覆盖组装为校验快照。离线 IFC 几何求值使用构建时随包复制的本地 WASM。 |
| `src/report.js`、`src/output.js` | 从同一次判定生成 local-issues JSON 或 CSV，处理退出码和文件发布。 |

规则执行与规则目录归 Validate Core。桌面工具栏可启动随包 CLI，在报告对话框中自动展示结果。[Validate Core](../validate-core/README.md) · [报告 Schema](../../contracts/validation-report-v1.schema.json) · [桌面面板](../../docs/desktop/ui.md#校验报告)

## 识别与取证

桌面在工程加载与识别完成后，将当前会话的 SHA、magic、识别版本、实体 ID、部件归属和属性来源地址一并交给本地 CLI。CLI 核对源身份后按清单读取 FAM 和 IFC 属性。单独运行命令时，变电使用 SDK 的工程识别与清单投影，线路使用共享的源图、地图分类与跨越物来源裁决。[桌面交接](../../desktop/src/app/composition/validationInventory.ts) · [离线取证](src/adapters/inventory.js)

初步设计使用工作簿「通用」列，施工图设计使用「产品」列。仅检查已启用且该阶段为「√」的属性。未取得非空值的必填属性列入所属实体的缺项。几何、类型、单位和值域均保留作人工参考。

V2 JSON 的 `assessment` 为 `attribute-presence`。`failedEntities[].missingAttributes` 按清册实体列出缺失属性，部件缺项随所属实体展示。同一实体只计一次。所选阶段没有启用要求的实体计为通过。JSON 保留来源信息供离线追溯。

# validateCLI

离线检查 GIM 的必填属性是否有值并生成本地报告。开发环境使用 Node 22、Python 3 与 Rust，先安装相邻共享包的锁定依赖。进入本目录执行以下命令。

```powershell
npm ci
npm run build
node dist/command.js --help
node dist/command.js station.gim --stage construction --out station-validation.json
node dist/command.js line.gim --stage preliminary --entity-type line:TOWER --dimension attribute --format csv --out towers.csv
```

构建时只读核对[工作簿与实体映射](../../docs/validateCLI/README.md)。索引过期会中止构建。构建产物包含当前操作系统的 Rust 归档读取器。设置 `VALIDATE_RELEASE=1` 可构建优化版读取器。`npm pack` 将 dist 打入本地 npm 包，安装后命令名为 `validateCLI`。JSON 报告可放在工程旁，文件名采用 `<工程文件主名>-validation.json`。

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
| `src/adapters/` | 读取变电和线路的清册、FAM 与 IFC STEP 属性，保留来源和局部诊断。 |
| `src/report.js`、`src/output.js` | 从同一次判定生成 local-issues JSON 或 CSV，处理退出码和文件发布。 |

规则执行与规则目录归 Validate Core。桌面工具栏可启动随包 CLI，在报告对话框中自动展示结果。[Validate Core](../validate-core/README.md) · [报告 Schema](../../contracts/validation-report-v1.schema.json) · [桌面面板](../../docs/desktop/ui.md#校验报告)

## 识别与取证

桌面在工程加载完成后将当前会话的 SHA 和 magic 交给本地 CLI。变电工程随附实体 ID、部件归属和属性来源地址。单独运行时由 SDK 生成同一清单。线路工程随附已加载的 CBM 来源图，单独运行时由 CLI 从归档构图。两种线路入口使用同一套来源关系和实体识别规则。[桌面交接](../../desktop/src/app/composition/validationInventory.ts) · [离线取证](src/adapters/inventory.js)

线路清册包含塔位、导地线、跨越物、基础、绝缘子串及线路附件。塔位实例读取自己的 FAM 和已确认塔身子节点的 FAM。基础和串的 FAM 归各自实例，DEV 的 FAM 归物理模板。一个可达 DEV 只登记一个模板，装配中每个金具或绝缘子的放置槽位都保留所属实例。报告按独立实例计数。坐标缺失不影响识别。未归属 CBM、未解析的结构或物理引用、类型冲突和装配循环会留下带来源的待确认项，报告标为 `PARTIAL`。未被引用的库存 DEV 不计入工程装配。[线路清册](../powerline-core/src/lineInventory.ts)

初步设计使用工作簿「通用」列，施工图设计使用「产品」列。仅检查已启用且该阶段为「√」的属性。未取得非空值的必填属性列入所属实体的缺项。JSON 和 CSV 以 `RULE_VIOLATION` 标记缺项。来源异常由诊断和来源记录说明，清册不完整仍返回 `PARTIAL`。几何、类型、单位和值域均保留作人工参考。

实体问题报告使用 v1 JSON。`assessment` 固定为 `attribute-presence`。`failedEntities[].missingAttributes` 按清册实体列出缺失属性，部件缺项随所属实体展示。同一实体只计一次。所选阶段没有启用要求的实体计为通过。JSON 保留来源信息供离线追溯。

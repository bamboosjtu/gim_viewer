# validateCLI

离线检查 GIM 在当前设计阶段的标准必填属性，按实际构件输出已证实的违规。开发环境使用 Node 22、Python 3 与 Rust，先安装相邻共享包的锁定依赖。进入本目录执行以下命令。

```powershell
npm ci
npm run build
node dist/command.js --help
node dist/command.js station.gim --stage construction --out station-validation.json
node dist/command.js line.gim --stage preliminary --entity-type line:TOWER --dimension attribute --format csv --out towers.csv
```

构建时只读核对[工作簿与实体映射](../../docs/validateCLI/README.md)。索引过期会中止构建。构建产物包含当前操作系统的 Rust 归档读取器。设置 `VALIDATE_RELEASE=1` 可构建优化版读取器。`npm pack` 将 dist 打入本地 npm 包，安装后命令名为 `validateCLI`。JSON 报告可放在工程旁，文件名采用 `<工程文件主名>-validation.json`。
`--expected-sha256` 可绑定待校验的源文件身份；身份不符时返回退出码 2 并保留原报告。
内置范围为 `substation-basic` 和 `line-basic`，也能传入 v1 项目配置 JSON。可重复指定 `--entity-type` 或 `--dimension`。`local-issues` 保留工程路径、原始值和证据地址。正式报告写入标准输出或指定文件。标准错误只报告执行错误。来源诊断保留在开发接口取得的快照中。

| 退出码 | 含义 |
| --- | --- |
| 0 | 通过，没有已证实的违规 |
| 1 | 不通过，存在已证实的违规构件 |
| 2 | 配置、输入、执行或输出失败 |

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
线路清册包含塔位、导地线、跨越物、基础、绝缘子串及线路附件。塔位实例读取自己的 FAM 和已确认塔身子节点的 FAM。基础和串的 FAM 归各自实例，DEV 的 FAM 归物理模板。一个可达 DEV 只登记一个模板，装配中每个金具或绝缘子的放置槽位都保留所属实例。同一模板不同放置独立计数。未识别的对象和来源缺口不自动产生违规。[线路清册](../powerline-core/src/lineInventory.ts)

## 如何阅读报告

先看退出码。校验正常结束且没有已证实的标准违规时，结论为 `PASS`。发现违规则为 `FAIL`。退出码 2 表示执行失败，已有报告不能用来判断这次输入。
初步设计对应工作簿的「通用」列，施工图设计对应「产品」列。只有启用且适用于该构件的必填属性，在完整可读的来源中缺失或为空时才会列出。读取失败、来源不全和渲染诊断都不属于违规。

- **JSON**　`verdict` 给出结论，`failedEntities` 只列违规构件。每个构件的 `issues` 包含各项违规的规则、工作表和行号。没有违规时清单为空。
- **CSV**　每行对应一个违规构件。同一构件的多个缺项合在同一行。没有违规时只保留表头。
- **桌面定位**　整件与部件按各自的来源 ID 定位。同名构件和重复放置分别列出。具体判据见[判定边界](../../docs/validateCLI/README.md#判定边界)。

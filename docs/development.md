# 开发指南

修改性能相关路径前先读[性能门禁](performance/gates.md)及[对应方向](performance/README.md)。现有 CI 负责结构、协议与计数；开发者选择本地性能复核范围。没有明确失效依据和成本说明，不新增高成本浏览器运行时校验。
本页是开发环境、命令、工作区约定和文档维护的唯一入口。运行时结构与模块边界见[系统架构](architecture.md)及[分层与依赖](architecture/layers.md)；门禁语义与证据规则见[验证](validation.md)；Benchmark 参数见 [Benchmark CLI](performance/benchmark.md)。

## 目录

- [环境与首次运行](#环境与首次运行)
- [日常命令](#日常命令)
- [测试与门禁命令](#测试与门禁命令)
- [变电冷开回退排查](#变电冷开回退排查)
- [Android 与 Python 工具](#android-与-python-工具)
- [工作区与临时目录](#工作区与临时目录)
- [持久化与运行时资产](#持久化与运行时资产)
- [文档维护](#文档维护)
- [相关文档](#相关文档)

## 环境与首次运行

- Windows x64 桌面开发使用 Node.js **>= 22**（`camera-controls` 3.1.2 的 engines 约束）。桌面与 Android 集成作业使用 Node 22，SDK tarball 另有 Node 24 / npm 11 作业。
- 桌面命令从 `desktop/` 执行，Android 命令从 `app/` 执行。Rust 门禁使用稳定工具链，首次运行前执行 `rustup component add rustfmt clippy`。
- 首次运行：

```powershell
cd packages/powerline-core
npm ci
cd ../powerline-viewer
npm ci
cd ../plugin-ui
npm ci
cd ../gim-sdk
npm ci
npm run build
cd ../patrol-core
npm ci
npm run build
cd ../../desktop
npm ci
npm run tauri:dev     # Tauri 开发窗口
```

`npm run dev` 启动浏览器开发模式（Vite，不含 Tauri 原生能力）。发布构建使用 `npm run tauri:build`，会生成 Release EXE、NSIS 安装包与 portable ZIP。
桌面 `npm run tauri:dev` 和 `npm run tauri:build` 会准备平台匹配的校验运行时，可在 `desktop/` 单独执行 `npm run validation:prepare`。安装包和 Windows Portable 包携带 Node、归档读取器、CLI 与 IFC WASM，最终用户可直接离线校验。准备阶段记录运行时文件 SHA-256，主程序在构建时绑定清单，在用户启动校验前核对文件。解包与生成报告使用独立临时目录，宿主完成后将报告原子发布至应用数据目录。单次执行 30 分钟超时后走取消和子进程回收流程。

## 日常命令

| 命令（在 `desktop/` 下） | 用途 |
|---|---|
| `npm run dev` | Vite 浏览器开发模式 |
| `npm run tauri:dev` | Tauri 开发窗口 |
| `npm run build` | TypeScript 检查 + Vite 生产分包 |
| `npm run tauri:build` | Release EXE、NSIS 与 portable ZIP |
| `npm run lint` | 生产源码按 Git 清单自动接入类型感知规则。各应用、共享模块和 Node 测试执行异步 lint |
| `npm run format:architecture` | 用 Prettier 格式化生产源码，包含未跟踪的新文件 |
| `npm run check:format` | 检查所有纳入范围的生产源码是否符合 Prettier 格式 |
| `npm run test:format-config` | 本地格式基础设施检查：用真实 Git 签出验证源码、PowerShell 和 Prettier 的 CRLF 约定，并核对构建工具需要的 LF 文件；Windows CI 只跑确定性的 `check:format` |
| `npm run check:rust` | Rustfmt 检查新增和修改的 Rust 文件，Clippy 检查原生核心、桌面、Android 宿主与导入插件的 Windows 目标 |
| `npm run check:version` | npm/Cargo 版本一致性；构建前自动执行 |
| `npm run check:types` | TypeScript 检查（含测试替身的接口完整性） |
| `npm run check:engineering-boundaries` | 纯领域、来源与 Viewer 边界检查 |
| `npm run generate:native-contracts` | 从 contracts/native-v1.json 生成 TS/Rust 原生 DTO、错误、命令名和共享版本 |
| `npm run test:native-contracts` | 生成漂移、类型所有权与共享夹具 TS 编译检查，无工程样本 |
| `cargo test --manifest-path src-tauri/Cargo.toml --lib command_registry --locked` | 桌面与 Android 命令注册表 AST 线程边界检查，无工程样本 |
| `npm run sync:engineering-catalog` | 从 SDK 的 JSON 生成词汇、内容指纹、盘点器配置副本和目录索引 |
| `npm run check:engineering-catalog` | JSON 目录、词汇命名空间、独立工具数据副本及目录文档一致性 |

核心 SDK 的源码、目录配置和测试位于 `packages/gim-sdk/`。首次构建先在该目录执行 `npm ci`，再在 `desktop/` 执行 `npm ci`。`npm run sdk:build` 构建独立 ESM，`npm run test:sdk` 在工作区 `tmp/` 中安装实际 SDK tarball，验证全部八个 ESM/类型出口和 Worker 数据移交。源码与目录维护见 [SDK 说明](../packages/gim-sdk/README.md)和[实体目录](engineering/catalogs/README.md)。
桌面 Vite / TypeScript / Vitest 用工作区源码别名连接包源码，构建默认 ESM 的行为由 SDK 独立消费者验证。模块测试可选择 `../packages/gim-sdk/src/semantic` 等原转发模块；test:module 会扩展 SDK 转发目标，并选择所属与依赖消费者测试。lint 从工作区根配置检查桌面与 SDK，并在两边测试中检查异步 Promise 使用。SDK 自带测试类型检查。

### 源码格式与 lint 范围

`scripts/format-architecture.mjs` 通过 Git 自动发现桌面、Android、共享包和指定脚本目录中已跟踪及未被忽略的新文件。新增、重命名和删除源码时无需手工登记。Prettier 检查范围内的生产源码。测试、夹具、生成的原生 v1 契约和构建产物使用各自的检查。
只有路径和 Git 对象 ID 都匹配且内容未变的登记文件可沿用基础 lint 规则。修改或重命名后，文件自动接受严格的类型感知检查，不更新原有豁免记录。
Git 签出、编辑器与 Prettier 默认使用 CRLF。桌面 `Cargo.toml` 和 Android `gradlew` 固定使用 LF。Blender 快照根据归一化的源码计算摘要。
格式与 Rust 门禁共用 `GIM_FORMAT_BASE`。本地默认为 HEAD 并包含未跟踪文件。Windows CI 使用 PR 基线或推送前的提交，首次推送分支用默认分支共同祖先，手工触发用当前提交的上一提交。签出缺少推送前的提交时，CI 按原 SHA 获取并验证它，再进行差异检查。Clippy 使用锁定依赖并检查各原生包的所有目标和特性，correctness 与 suspicious 诊断按错误处理。历史文档注释和属性的两项空行诊断保留为警告，版本控制中的 Rust 源文件统一通过 Rustfmt 检查。

### 版本与依赖

应用版本以 `desktop/package.json` 为准；Tauri 配置引用该文件。portable 组包还会读取 EXE 的 ProductVersion，拒绝把旧程序标成新版本。发布与资产细节见[平台、安全与发布](architecture/platform.md)。
Desktop、Android 前端与 SDK 的 TypeScript 固定为 5.9.3，Vitest 固定为 2.0.0。各可独立安装的软件包保留自己的锁文件。

## 测试与门禁命令

`desktop/` 下的 `npm run test:recognition` 在独立 Node 环境运行实体识别与来源证据专项，不启动几何编译或渲染；对应 CI 为 Windows Desktop CI 中的 recognition 步骤。

| 命令（在 `desktop/` 下） | 范围 |
|---|---|
| `npm test` | 快速单元测试（不启动 Cargo、不读工程样本） |
| `npm run test:module -- engineering gim/engineering` | 按模块及源码依赖运行相关测试，包含其他模块中的消费者；也可传具体源文件或 `../packages/powerline-core/src` |
| `npm run test:sqlite` | 真实 SQLite 往返（构建一次 Rust harness） |
| `npm run test:engineering:worker` | 本地无样本夹具，使用 headless Edge 检查真实 Worker、Blob、缓存和取消（`desktop/tests/engineering/worker-check.html`） |
| `npm run local-tests:check` | 检查跟踪的 `local-tests/mini-samples.example.json` |
| `npm run test:local -- --build <原生构建清单>` | 打开开发者登记的一变、一线、一设备；skip 不计通过 |
| `npm run test:coverage` | 领域、来源及打开/Viewer/线路热点逐文件覆盖率下限，权威门槛见验证文档 |
| `npm run test:module -- viewer infrastructure/native` | 按模块发现 IFC 转换、会话竞态、缓存、开洞策略和原生提取的测试及消费者 |
| `npm run test:ifc-connections-local` | 仅本地：真实 web-ifc/WASM 分块/完整扫描对照和实际堆增长；默认 Node，追加 `-- --build <隔离构建清单>` 在固定 WebView2 执行同一案例；证据写入 `tmp/local-tests/`，不加入 CI |
| `npm run test:acceptance-tools` | 验收构建、清单与探针协议 |
| `npm run test:measurement-tools` | 测量 CLI、Trace、CPU 采集、系统诊断边界与正确性规则（无工程样本） |
| `npm run test:local-contract` | 本地注册表协议 |

Windows CI 有前端与 Rust 集成作业，以及独立的 SDK tarball 消费作业。集成作业检查版本、分层、类型、lint、测量协议、覆盖率、原生单测和前端构建。`workflow_dispatch` 还构建并上传便携 Benchmark 发布包。Android PR 和 main 的 push 构建 ARM64 调试 APK 并执行 Android 插件单测，手动签包在签名前也执行插件单测。其他分支的直接 push 执行前端与脚本检查。性能样本及其接受决定由开发者在本地完成。
CI Action 版本由 `.github/action-versions.json` 统一登记。GitHub 维护的 Action 固定于各自的主版本，第三方仓库 Action 固定于完整的提交 SHA。Windows Desktop CI 运行 `node .github/scripts/check-action-versions.mjs`，核对所有工作流的引用与登记值。四个工具 CI 各自只签出本工具目录。六个工作流对分支推送和 PR 共用源码与构建输入白名单，发布标签与手动构建入口独立。纯 README、文档、截图、图标、字体和音视频变更可在本地执行 `node .github/scripts/check-docs.mjs` 检查文档引用。

| 自动 CI | 匹配的变更 |
| --- | --- |
| Windows Desktop CI | 桌面、跨端集成和原生测试使用的代码、依赖与规则目录，独立样本验证脚本与纯值测试、分层检查覆盖的工具代码和工作流配置 |
| Android CI | 移动前端、Android 原生代码与构建配置，以及移动端使用的共享包、原生库和契约 |
| 四个独立工具 CI | 各工具的实现、测试、构建脚本、依赖清单及其自身工作流 |

HTML、CSS、可执行的 WASM 和规则 JSON 是相应产品的构建输入。同时修改代码与文档时，按代码所属范围运行。
单元测试随模块放入 `__tests__/`，共享包持有自己的测试，跨模块编排测试归编排模块；组织规则见[测试组织](validation.md#测试组织)。`test:module` 在 desktop 和 app 下均可使用，会加载各自的 Vitest 配置及排除规则；它不替代独立的原生/样本门禁。
完整命令清单与逐项门禁条件见[验证](validation.md)。远程 CI 只运行无工程样本的单元测试、静态检查和构建；真实与合成工程样本、性能矩阵只在开发者本地运行。
批量冷暖、比较与报告使用 `npm run bench -- ...`，命令、注册表与报告约定见 [Benchmark CLI](performance/benchmark.md)；单机验收步骤见[性能测试指南](performance/guide.md)。详细 Trace、CPU/Allocation/Heap Profile 和 GPU Query 需要显式 `--diagnostics` 配置。WPR/PMC 系统录制不可用，Perfetto 用于查看导出的私有 Trace。
原生侧：

```powershell
cargo check --manifest-path desktop/src-tauri/Cargo.toml
cargo test --lib --manifest-path desktop/src-tauri/Cargo.toml
cargo test --lib --manifest-path app/src-tauri/Cargo.toml
cargo test --manifest-path crates/gim-native-core/Cargo.toml
```

### 覆盖率与 Worker 输入协议

CI 独立运行 SDK 用例，将其覆盖率与桌面消费者的结果合并验收。桌面与线路几何门槛见[桌面覆盖率策略](../desktop/coverage-policy.json)。SDK 独立测试与合并报告共用 [SDK 覆盖率策略](../packages/gim-sdk/coverage-policy.json)。
在 `desktop/` 中可单独验证来源按需输入的 Worker 协议。命令使用无头浏览器和内存 DTO，核对批量输入、物理与语义数据复用及测量控制消息。结果写入 `output/log/source-input-browser.json`，不读取工程样本。

```powershell
node ../scripts/with-workspace-temp.mjs scripts/engineering/check-worker-browser.mjs "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe" 14358 source-input
```

## 变电冷开回退排查

先从[当前性能参考基线](performance/baseline.md)找到同一方案。500 kV 组里，`500-B1-1` 的冷开曾由 IFC 决定完成时刻，`500-B1-4` 则要等 DEV。只看电压组最大值会把两个问题混在一起。120 秒和 140 秒都只是排查线索，不设为 CI 门槛或超时值。

1. **确认配对。** 在[私有批次](performance/benchmark.md#比较与基线)核对来源 SHA、冷暖、工作量、动作、视口、计时策略和固定运行时。查构建清单的 `dirty`、`sourceFingerprint`、`executableSha256`。同一个 Git 提交可对应多个不同程序。核对校准、机器负载和采样缺口，保留相反结果，不能凭单次慢例锁定某次提交。
2. **找到最后完成的工作。** 同一行对照 `firstGeometryMs`、`modelTreeReadyMs`、`devBaseSettledMs`、`ifcBaseSettledMs`、`cachePublishMs` 和 `settledMs`。首次可见、导航就绪与完全结算分开判断。轨道可重叠，缺失值保留为空。
3. **沿时间线核实。** 从 `stages.csv` 找到变化最大的阶段，再按 runId 在私有任务明细中核对开始、结束和等待。只有汇总时不推断逐任务顺序。若确需 [CPU Profile](performance/benchmark.md#详细-trace-与-profile)，对准具体执行器及慢阶段，检查产物是否可用。短生命周期 Worker 退出会丢失采样。诊断耗时与普通 Benchmark 分列。

| 现象 | 先核对 | 防止再次回退 |
| --- | --- | --- |
| 首次可见接近旧值，IFC 基础和完全结算一起变晚 | 按来源核对缓存命中、准入、Worker 排队、初始化、`ifc.preparationMs`、`ifc.importWithBoundsMs` 和模型交接 | 保留[按队列复用、按文件隔离](performance/ifc-and-spatial.md#门禁)。后续文件的 `orderedFileWait` 已包含前序等待，不能逐行累加 |
| DEV 晚于 IFC | 检查唯一模板、实例、缓存读、实际编译、导出、解码、场景提交及内存压力 | 复查[模板与放置](performance/geometry-and-lod.md)，区分 L0 内容、放置和当前驻留层级。不能靠少加载、少画或跳过失败提速 |
| 基础几何已齐，导航或最终结算仍晚 | 查 `engineering.normalize`、`engineering.cache-encode`、传输分页、写盘和后台排空 | 保留[工程编码器](../desktop/src/infrastructure/cache/engineeringSourceCodec.ts)的同序字段复用、递归路径检查和对象身份。比对分页与落盘结果、暖开恢复和取消，不能提前结算 |
| 冷开提速但私有内存峰值上升 | 对照同样本进程树峰值、Worker 堆、WASM 容量与队列结束后的释放 | 先排除跨会话残留或持续增长，再评估速度与峰值的取舍。跨版本峰值和同轮多次开闭的保留增长分列 |

修改后按开发者选定范围做冷暖复核，逐项对照来源、表示、内容摘要、缺口和任务终态。只有新增差异才补相应证据。基线变更时同步更新 [README](../README.md#性能基线) 与[基线记录](performance/baseline.md)，保留慢例和实际代价。

## Android 与 Python 工具

独立样本复核的入口是 [gim-sample-verification](../.agents/skills/gim-sample-verification/SKILL.md)。[CLI 文档](../.agents/skills/gim-sample-verification/scripts/README.md)提供 Python 和 Windows 调用示例。Windows CI 只运行无需工程输入的纯规则测试。带归档和目录的回归在本地执行。

### 插件安装与设置

插件设置和只读数据视图共用 `packages/plugin-ui`。首次构建在该目录执行 `npm ci`，再安装宿主依赖。Android 原生构建使用 Python 3、NDK 28.2.13676358 和固定版本的 Node.js Mobile 18.20.4 ARM64 发行包。Gradle 构建任务从上游下载并校验归档与运行库。离线构建可将 `GIM_NODE_MOBILE_ARCHIVE` 设为同一上游 ZIP 的本地路径。下载缓存与 JNI 输出位于模块构建目录。运行时来自公开制品，业务插件由用户另行安装。[构建与校验脚本](../crates/tauri-plugin-gim-import/android/runtime/prepare_runtime.py)
桌面端同样安装已验签的 `.zip`，由 `desktop/src-tauri/src/plugins.rs` 持有包、设置和查询生命周期；查询通过 `desktop/scripts/plugin-runtime/plugin-runner.cjs` 在独立 Node 子进程中执行，`prepare-validation-cli.mjs` 将该运行器复制到 `validation-cli/`。桌面凭据只以 Windows DPAPI 密文保存。插件包、日志和仓库不得包含真实账号或工程地理数据。
Android 从 `app/` 执行，环境要求（JDK 17、Android SDK 36、NDK 28+、Rust Android target）与构建步骤见 [App README](../app/README.md)：

```powershell
cd app
npm ci
npm run dev
npm run build
npm test
```

Python 工具位于 `tools/`，各自维护 `.venv` 与打包配置；构建、参数和排查见 [tools/README.md](../tools/README.md)。工具的目录归属见[项目目录](architecture.md#项目目录与模块归属)。
独立漫游转换工具见 [gim_blender](../tools/gim_blender/README.md)：`tools/gim_blender/build.ps1` 生成目录包，可用 `-BlenderDirectory <便携目录> -Publish` 包含 Blender 并生成 ZIP；导入数据固定在 exe 旁 `data/`。GUI 只调用独立 Node 服务，服务、漫游前端与转换器分别运行；`start_demo.cmd` / `stop_demo.cmd` 可脱离 GUI 启停，命令行和窗口顶部显示实际端口与地址。它自带解析和几何实现副本，构建与运行不读取主程序资源。`gim_blender` CI 在 Windows runner 上构建、启动自检并校验精简 GUI 包的 ZIP/SHA-256；可选便携 Blender 运行时仍由开发者本地提供，不在 CI 下载。

## 工作区与临时目录

- 测试与验证的临时输入、缓存、子进程 `TEMP/TMP/TMPDIR` 必须位于工作区 `tmp/`；权威 Benchmark 结果和 Trace/Profile 也保存在 `tmp/gim-bench/`，`output/` 默认写入匿名派生视图（显式非匿名 survey 例外）。
- 本地验证使用独立的任务目录，记录生成的构建路径、批次、运行 ID 和输入副本。Node 测试通过 [工作区临时目录入口](../scripts/with-workspace-temp.mjs)设置子进程环境。系统目录不得用作测试数据。
- Edge 工程检查为每次运行创建独立的浏览器配置目录。检查结束时通过该实例的调试连接请求退出，释放本次启动的进程并删除专属配置目录。检查报告保留在 `output/`。
- 清理前确认任务已结束，逐项核对路径、目录联接和文件归属。可清理本任务的编译缓存、测试副本和用完的运行环境。开发者输入、原始测量报告、历史证据和其他任务的数据必须保留。不要按时间、前缀或大小批量删除共享目录。
- `demo/` 是开发者自备模型目录，不进入 Git；基础功能样本使用 [`desktop/local-tests/mini-samples.example.json`](../desktop/local-tests/mini-samples.example.json)，缺样本明确跳过。
- 性能样本按形成目的登记在 [`benchmarks/l0/`、`l1/`、`l2/`](../benchmarks/README.md)，GIM 文件不随仓库分发。
- 样本缺失导致的 skip 不是通过；本地 Benchmark 报告只代表所记录的构建、样本和运行环境。

## 持久化与运行时资产

首次正式发布前 SQLite 物理 schema 固定为 v1；开发库结构变更由开发者删除旧数据重建，不维护开发版迁移。语义、DEV 几何、IFC 等派生缓存分别按[缓存域](architecture/caches.md)失效。
`desktop/public/worker-bundle.js`、`libarchive.wasm` 和 `wasm/web-ifc*.wasm` 是运行时资产，随项目提交，由桌面脚本在 `predev`/`prebuild` 阶段准备。修改打包或缓存时，按[平台、安全与发布](architecture/platform.md)及[缓存域](architecture/caches.md)核对。

## 文档维护

长期文档只描述当前状态：

- 架构在 `docs/architecture/`，工程实体在 `docs/engineering/`，格式在 `docs/schema/`；
- 未关闭缺陷只在 [`docs/open-issues.md`](open-issues.md) 维护；
- 写作约定、文档地图与单一权威表见[文档首页](README.md)；
- 研究材料在 `research/`，复核后把稳定结论并入 `docs/`，不把研究候选写成产品事实。

需要重新生成或核对机器目录索引时，可在 `desktop/` 手动执行：

```powershell
npm run check:engineering-catalog
```

文档按[写作与维护](README.md#写作与维护)组织。运行 `node .github/scripts/check-docs.mjs` 检查仓库链接、锚点与表格结构。产品行为与验收范围需要对照源码、测试和运行证据核实。

## 相关文档

- [系统架构](architecture.md)：系统边界、目录归属与运行时主干。
- [分层与依赖](architecture/layers.md)：目录所有权与依赖规则。
- [验证](validation.md)：证据边界、不变量与门禁选择。
- [Benchmark CLI](performance/benchmark.md)：批量冷暖、比较与报告。
- [性能测试指南](performance/guide.md)：单机验收的测量口径与步骤。
- [文档首页](README.md)：文档地图、写作约定与单一权威表。

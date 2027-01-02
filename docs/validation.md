# 正确性与验证

Viewer 对规范不符合采用 Best-Effort。未知 MOD 标签及原始字段保留在来源记录；同文档内已支持的兄弟图元可以独立生成和展示。运行时记录局部失败、范围未知及近似质量。Validate CLI 的 FAIL 不参与打开或渲染准入。文件越界、归档安全、资源配额与非法放置仍在相应边界生效。
本页维护**正确性门禁、证据边界和证据记录规则**：哪些证据能证明什么、哪些不变量必须成立、自动与人工门禁如何选择和记录。环境、命令语法与工作区约定由[开发指南](development.md)维护，本页只保留“门禁命令 → 证明什么”的映射。
实现机制、性能结果和样本统计不在本页维护：

- 当前实现见[系统架构](architecture.md)及各主题文档；
- 工程实体、三视图和目录见[工程实体模型](engineering/README.md)；
- 性能测量口径 见[性能测试指南](performance/guide.md)；权威实测与验收证据在开发者本地 `tmp/gim-bench/`，`output/` 为默认匿名派生视图（显式非匿名 survey 例外）；
- 样本身份与格式统计见[样本台账](schema/sample-corpus.md)；
- 未关闭缺陷与已接受限制见[问题与限制](open-issues.md)。

## 目录

- [证据边界](#证据边界)
- [必须成立的不变量](#必须成立的不变量)
- [自动验证](#自动验证)
- [测试组织](#测试组织)
- [按改动选择门禁](#按改动选择门禁)
- [真实桌面复核](#真实桌面复核)
- [移动端验证](#移动端验证)
- [证据记录](#证据记录)
- [覆盖率与静态检查](#覆盖率与静态检查)
- [相关文档](#相关文档)

## 证据边界

源包事实、当前源码、自动测试、真实桌面/移动交互属于不同证据层：

| 证据 | 能证明 | 不能证明 |
|---|---|---|
| 源包 SHA/清单/解包 | 输入身份、条目与引用存在 | 场景可达、渲染正确 |
| 单元/集成测试 | 代码契约、边界与竞态 | 真实 WebView、GPU、完整样本 |
| 真实桌面交互 | 当前构建的打开、选择、缓存、坐标 | 其他机器/其他包、长期稳定性 |
| 性能计时 | 指定输入/构件的耗时 | 不同工作量或不同构建的“提速” |
| Trace/Profile 诊断 | 单次运行的等待、阻塞候选、CPU/内存热点与未归因区间 | 产品性能结论、跨构建因果或优化收益 |

同一结论必须注明输入身份、构建、缓存状态与操作路径；不能用不同构建或不同工作量的成功结果互相替代。
测试临时输入、输出、子进程 `TEMP/TMP/TMPDIR` 统一使用工作区根目录 `tmp/`，可分享报告写入 `output/`；Benchmark 的权威私有报告仍在 `tmp/`。禁止访问系统目录作为测试数据或清理目标。Node 测试入口通过工作区临时目录启动器运行，Rust 测试从编译期工作区路径取得临时目录。
测试集和对照基线由开发者自行构建。Benchmark 的权威结果保存在工作区 `tmp/` 私有报告，`output/` 默认只提供匿名派生视图；显式非匿名 survey 仅允许展示标准方案号和已匿名验证样本名，仍不能作为 gate 或批准输入。两者都只描述所记录的构建、样本和运行环境，不能将缺样本跳过或单元测试通过表述为复杂工程验收通过。

## 必须成立的不变量

当前的识别回归还需分别断言：Inventory 查询零新增 IO、单 FAM 请求不读无关 FAM、属性记录/赋值/原文范围守恒、PARTINDEX 唯一/多/无候选及双重用途、设备类型与用途/类别/边界独立、识别异常保留来源/几何、组成投影异常保留实体/来源视图。标准字段 verified 不扩大到同一行其他字段。自动测试不替代三类设备真实样本差异审查与本地性能复核。
下表按主题列出当前实现必须成立的检查要求。

| 主题 | 检查要求 |
|---|---|
| 源身份 | magic 决定类型；源改变拒绝继续；源 SHA 与缓存一致 |
| 路径 | 大小写、分隔符兼容；全局 resolver；唯一候选才挂接 |
| FAM | 原文/行号可追溯；重复行不丢；单值视图与原记录分离 |
| PARTINDEX | 按 DEV 身份关联；限制父装配子树；歧义保留；不增加 seed |
| 工程来源 | 从实际文件/CBM/DEV/IFC 建图；不接收旧展示树；缺条目/歧义/循环保留；来源完整性可核对 |
| 工程整体 | 身份不使用 F2/F3/F4、展示名、数组顺序或 Mesh；每份来源唯一主归属；未知/待归保留 |
| 装置性材料 | [边界反例](../packages/gim-sdk/src/semantic/__tests__/materialBoundary.test.ts)覆盖父名污染、缺失 PARTINDEX、同类父子、上级声明冲突、独立计量和重复放置。核对原始名称和物理父边未改、同一实例只计入一个整体、候选附件没有升格为受检产品。用[桌面往返测试](../desktop/src/services/engineering/__tests__/assemblyNavigation.test.ts)核对单列依据、选择范围和返回上级。 |
| 成套设备 | [功能与分相](../packages/gim-sdk/src/semantic/__tests__/assemblyMembers.test.ts)覆盖共箱、同模板多次放置、分相父链和独立边界。核对每个整体的成员集合、直接父边和可达节点，禁止按相别复制共箱或合并同名实物。 |
| 舱体与柜位 | [多层装配](../packages/gim-sdk/src/semantic/__tests__/enclosures.test.ts)和[来源声明](../packages/gim-sdk/src/adapters/__tests__/enclosureDeclarations.test.ts)核对同一柜模板多次放置、柜内设备与接口、独立安装、非标准上级和 IFC 代理。在[桌面往返测试](../desktop/src/services/engineering/__tests__/assemblyNavigation.test.ts)中从舱体进入第二个柜的第二个装置，再返回对应柜位与舱体。核对主归属唯一、同名实例可辨、模板未被位置标记拆散。 |
| 逻辑间隔 | [关联索引](../packages/gim-sdk/src/projection/__tests__/logicalAssembly.test.ts)与[桌面往返](../desktop/src/services/engineering/__tests__/assemblyNavigation.test.ts)覆盖跨间隔、重复键、冲突、虚拟元件和无图纸。用独立对照表核实间隔，分别统计直连与随上级导航。只有成员总数一致仍可能漏掉挂在 Bay 或 Group 下的子设备。 |
| 来源层级变化 | 等价的断路器声明与真实装配在 F2、F3、F4 输出同一类别和部件归属。按来源角色核对结果，允许 ID 随路径变化。[适配层回归](../packages/gim-sdk/src/adapters/__tests__/objectEvidence.test.ts) |
| 表示绑定 | 按来源 ID 绑定；同名/同模板/邻近不补造；粗表示跨整体时 ambiguous；变量替换不改变选择身份 |
| 三视图 | 清册/组成/来源覆盖整体与对应来源；清册按类别、子类、名称模板分组且不合并同名实例；分组计数按实体去重；来源可追溯整体；空声明组不伪造成员 |
| 点击/拖拽 | 左键单击才选择；移动 >5 px 不选；三维点击不自动定位；相机手势不产生选择请求 |
| 递归装配 | PHM→PHM 可达；逐边矩阵；分支防环；合法重复路径保留 |
| 模板共享 | clean DEV 解析数接近 unique DEV；placement 不修改共享 geometry |
| 变换 | 非单位阵、旋转、缩放、镜像与深层路径保持；单位/轴转换只应用一次 |
| 缓存几何 | 冷/暖/raw fallback 同引用语义；坏 GLB 局部回退；失败不写完整标记 |
| IFC 顺序 | 首个 anchor 一致；模型数量、GUID 与 IFC/MOD 相对位置一致 |
| Spatial | hit 不重扫 STEP；坏 snapshot 拒绝；nodes/objects/links/placement/source 等价 |
| 选择 | 慢 A/快 B 后属性、高亮、相机、树全部属于 B；重复 B 不新增 occurrence |
| 视角历史 | 返回前结算待记录移动；失败保留历史；代次拒绝旧完成；取消后不跳回旧目的地 |
| 静态容器 | 每帧不重算静态子树；动态对象、重挂载与显式锚点更新仍传播世界矩阵 |
| 缓存视图 | 借用视图只在同一次同步解包内；返回缓冲独立、偏移为 0，不引用相邻条目 |
| 工程切换 | A 未完成时切 B：A 的 worker、slice、恢复结果不提交 B |
| 线路图 | 唯一路径节点与引用边分开；共享边界塔不丢；同塔跳线不当跨塔档 |
| 安全 | SLD 禁执行/外部资源；解压配额；异常局部来源隔离 |

## 自动验证

跨语言契约由 `npm run test:native-contracts` 检查生成输出、DTO 所有权和共享夹具的 TS 编译；范围包括图、几何引用/manifest、提取、平台元数据、命令名和共享版本，借用序列化视图保持无条目复制；`gim-native-core` Rust 单测对同一 JSON 夹具做序列化往返，检查必需 nullable、未知字段/错误码。注册表测试对照生成命令名集合，并要求桌面、Android 和平台插件使用生成的错误 DTO；TS 编译约束 command union，边界脚本拒绝原生命令字面量。前端回归分别验证 code 与展示文本无关、pack 完整性、来源物化重试和未知协议拒绝；合法响应解码故障仍可恢复已提交的源 SHA 清单，安全/源/会话错误不能换解码器。
原生命令线程门禁随桌面 `cargo test --lib` 执行，亦可用 `cargo test --manifest-path desktop/src-tauri/Cargo.toml --lib command_registry --locked` 定向运行。它对照桌面/Android 注册表检查 async 工作入口、spawn_blocking 范围和内存取消例外；回归另外覆盖排队后的源替换/线路 session 替换、旧解压预检、读锁期间取消、文件授权与 SHA、任务 panic 后恢复。这些检查证明线程与提交契约，不证明真实磁盘吞吐、WebView 响应或性能收益。Android 主机侧库测试不替代真机验收。
远程 CI 仅运行不依赖工程样本的单元测试、静态检查和构建；真实与合成工程样本、九工程对照和性能矩阵均不纳入 CI。命令语法、环境和工作区约定见[开发指南](development.md)。

### Desktop 第一人称巡视本地验收

在 `desktop/` 运行 `npm run bench -- build` 取得本地 Release 基准构建清单，再执行 `npm run test:patrol:local -- --build <清单绝对路径>`。默认在独立 WebView2 profile 中依次打开 110-A2-1 室外站和 110-A3-1 楼梯工程。可用 `--sample 110-B1-2` 单独复核只有型材型号的样本。先验证首次编译场景后从大门进入，退出再进入时命中已编译场景且编译次数保持不变，随后自选起点完成道路或楼梯路线。按实际输入核对移动、静止、检查来源、两点测量、再进入时的脚底位置和朝向、主动返回大门与原自由视角恢复；楼梯路线使用拖动环顾回退，在不拖动鼠标的条件下按 W 上到平台、按 S 回到起始踏面。报告记录脚底扫掠首次进入相邻导航块时前后两次移动绘制的间隔（`ascent.boundaryFrameMs`），以及上行期间使用驻留网格的次数。同时核对采样眼高与 1.68 m 的偏差、无鼠标输入时上下楼前后的观察方向。结果写入工作区 `output/log/patrol-*/`。真实样本缺失或路线未完成时返回失败，远程 CI 仅运行轻量契约。

## 测试组织

测试跟随被测模块，按模块边界组织，不按某轮任务、缺陷编号或开发阶段散放。模块搬迁、拆分或公开契约变化时，测试、共享夹具、发现入口和当前文档引用在同一变更中更新。断言跟随明确的新契约调整，保留身份、归属、几何及跨模块交互的不变量。

| 测试归属 | 位置与入口 |
|---|---|
| 桌面 TS 模块 | `desktop/src/<模块>/__tests__/*.test.ts`；子模块有自己的 `__tests__`，例如 `services/engineering/`、`ui/shell/` |
| GIM SDK | `packages/gim-sdk/src/<模块>/__tests__/` 持有 DTO 与纯能力测试，桌面仅保留真实消费者测试 |
| 平台桥接 | `desktop/bridge/__tests__/`；SQLite 仍使用独立配置，不进入默认单测 |
| 共享线路核心及基础包 | `packages/powerline-core/`、`packages/gim-primitives/`、`packages/contracts-native/` 的模块邻近 `__tests__/`，由 Desktop 和 Android 的 Vitest 发现 |
| Android 自身模块 | `app/src/<模块>/__tests__/`；真实样本在 `app/tests/local/`，只由显式本地配置发现 |
| Node 开发脚本 | 与脚本同目录的 `*.test.mjs`；Browser Worker 夹具仍在 `desktop/tests/<模块>/` |
| 独立 Python 工具 | 各工具 `tests/unit/test_<模块>.py` 与 `tests/local/test_<模块>.py`；CI 自动发现整个 `unit/`，不靠固定文件名白名单 |
| 工具契约与夹具 | `tools/gim_element/tests/contracts/` 保存共享来源 DTO；`tests/support.py` 保存测试支持，不让测试模块互相导入 |
| 手动浏览器检查 | `tools/gim_device/tests/manual/`，显式启动 Playwright，不由 unittest 或 CI 自动发现 |
| Rust | 模块内 `#[cfg(test)]` 和各 crate 的集成测试，保持原生模块归属 |

跨模块测试归实际编排入口或适配模块；例如组成投影服务的集成测试留在 services，空间投影算法测试归 `services/engineering/`。测试覆盖多个模块时，不复制测试到每个模块。
只用于测试拼装来源与识别结果的组合器放模块 `__tests__/fixtures.ts`，调用实际的来源收集与归一化接口。产品代码分别编排这两个阶段，不为旧测试保留同步组合入口或重复解码实现。
桌面和 Android 均提供 `npm run test:module -- <目录或源文件> [...]`。该入口使用当前应用的 Vitest 配置，递归收集所选模块的源码与自有测试，再由 Vitest 的依赖图选择关联测试，因此会同时运行其他模块中的消费者测试。它沿用现有发现/排除规则，不启动真实样本、SQLite 原生集成或性能矩阵。全量 `npm test` 和独立门禁仍保留。
共享 JSON 契约夹具使用静态导入纳入依赖图；例如识别契约 JSON 改动可直接选择跨语言对照测试。动态文件读取和 Python 子进程内部依赖不属于 JS 导入图；独立算法修改仍同时执行工具 `unit/` 与对应 TS 模块门禁。
在 `desktop/` 执行 `npm run test:module -- ../packages/gim-sdk/src/semantic ../packages/gim-sdk/src/source` 可核对领域、来源适配及桌面消费者。单文件变更可指定对应 SDK 源文件，共享线路核心可传 `../packages/powerline-core/src`。识别和投影测试应按当前目录核对公开结果。

| 门禁命令（`desktop/` 下） | 证明什么 |
|---|---|
| `npm test` | 快速单元测试；不启动 Cargo |
| `npm run test:sqlite` | 真实 SQLite 集成；构建一次后直接运行 harness |
| `npm run local-tests:check` | 检查跟踪的 `mini-samples.example.json`；缺样本明确跳过 |
| `npm run test:local -- --build <原生构建清单>` | 运行可用样本。全缺时写入 `no-samples.json` 并以 2 退出，部分缺失时保留未完成状态 |
| `npm run test:engineering:worker` | 本地工程 Worker 的 Blob、缓存传输与取消。Windows CI 使用 `patrol` 参数，覆盖 Worker 缓冲区移交、IndexedDB 与巡视控件 |
| `npm run test:measurement-tools` | 测量 CLI、Trace 分析与导出、诊断配置、系统采集边界、最终证据与会话一致性。仅验证无样本协议。 |
| `npm run build` | TypeScript 检查与生产分包 |
| `cargo check --manifest-path src-tauri/Cargo.toml` | Rust 编译检查 |

本地入口和可编辑的跟踪注册表见[开发者本地验收](../desktop/local-tests/README.md)。

### SQLite 集成门禁

- 独立于单元测试和样本回归；Windows CI 必须单独执行 `test:sqlite`。
- 准备阶段最多 10 分钟，通过 Cargo JSON 产物消息取得本次测试程序。
- 每次 SQLite 执行最多 30 秒，外层测试最多 60 秒。
- 输入、输出和临时 SQLite 文件位于已忽略的 `tmp/sqlite-tests/sqlite/`；每次调用独立目录，进程退出后清理。

## 按改动选择门禁

### 性能开发门禁

[性能门禁](performance/gates.md)是打开、来源、几何、缓存、投影、交互和测量改动的开发审查入口；[方向索引](performance/README.md)给出当前做法、反例和已有检查落点。现有 CI 的边界、类型、协议与计数测试保护结构，不运行工程样本或性能矩阵，也不增加统一耗时/内存增长线。
新增或扩大运行时 hash、逐顶点/三角形复核及重复全图扫描，须说明具体失效依据、边界/频率、复用方案和成本；无理由不通过审查。该约束不是添加产品校核器或再做一次生产校验。普通暖模板额外 digest/源读取/编译应为零，已有 bounds 的模板不再审计顶点或重复遍历；由 `devLodRuntime`、`devGlbTemplateRuntime` 的轻量用例保护。
功能/正确性成本、性能收益和测量完整性独立评估；不通过移动结算时点或减少工作量认定提速。只对新改动、失败或证据缺口补必要检查，真实复核范围及接受由开发者选择，不默认完整矩阵。结构用例通过不能关闭尚未完成的原生性能验收。
改动范围较窄时，优先运行对应的专项门禁；完整命令清单见[开发指南](development.md)。

| 改动范围 | 门禁（`desktop/` 下） |
|---|---|
| IFC 加载/转换 | `npm run test:module -- viewer infrastructure/native`；连接几何真实指针和固定 WebView2 另见下述本地门禁 |
| 静态容器矩阵 | `src/viewer/__tests__/staticContainer.test.ts` |
| 视角历史 | `src/viewer/__tests__/viewHistory.test.ts`、`src/ui/__tests__/viewHistoryFeedback.test.ts` |
| 原生批读/GIMR 协议 | `bridge/__tests__/devLodCache.test.ts`、`bridge/__tests__/devLodNativeBatch.test.ts`、`src/infrastructure/native/__tests__/projectFileEnvelope.test.ts`、`projectFiles.test.ts` |
| DEV 几何/缓存/选择 | `devGeometryWorkerClient`、`devLodRuntime`、`devGlbTemplateRuntime`、`xmlModGeometry` 对应测试 |
| 按需绘制/相机取景 | `src/viewer/__tests__/demandRendering.test.ts`、`src/viewer/__tests__/cameraFraming.test.ts` |
| 真实几何与原生读写 | `npm run validation:prepare` 后从仓库根目录运行 `python -B scripts/verify-local-samples.py`，详见[本地样本回归](#本地样本回归) |
| 本地真实工程 | `npm run test:local` 或 `npm run bench -- batch`；缺样本与跳过须单列，不计通过 |
| 测量协议/Trace/诊断 | `npm run test:measurement-tools`；不运行工程样本，不证明真实 Trace 覆盖或系统级诊断可用 |
| 基线批准/几何等价 | `npm run bench -- accept-measurement`、`approve-baseline`、`approve-geometry-change`。PASS 和有来源证据的 PARTIAL 走同一批准入口，几何内容变化另行提供等价证据 |

样本只读检查使用[样本验证技能](../.agents/skills/gim-sample-verification/SKILL.md)。从根目录运行 `python -B .agents/skills/gim-sample-verification/scripts/verify.py probe demo/substations/substation01.gim` 可核对原包身份和压缩签名。读取 7z 内容前参见[依赖、命令和退出码](../.agents/skills/gim-sample-verification/scripts/README.md)。`compare` 用于同源快照，`check` 只核对指定的独立断言。局部缺口、输入错误和来源不可比分别报告。不要把自比或静态相等视为渲染验收。
Windows CI 仅运行 Skill 的 `tests/unit/` 纯值与协议测试。本地 `tests/local/` 覆盖容器、最小目录、装配、线路、对象关联和对照命令。真实样本可按[本地台账复核](../.agents/skills/gim-sample-verification/scripts/README.md#资源与复核)选择范围。没有原包或依赖时不记通过。
真实工程验收使用开发者私有注册表与原生运行报告。工程归属签认按样本 SHA 关联来源 occurrence、类别、直接父级、所属整体和成员状态，记录签认人、日期、结论及差异原因。

## 本地样本回归

常规测试可在没有工程包的环境中运行。3 项前端测试和 4 项 Rust 测试需要开发者本地的真实输入，默认分别显示为跳过和忽略。SQLite 登记的写锁用例只需要临时数据库，常规 Rust 测试直接覆盖记录复用和源摘要变化。
在 Windows 上按[开发指南](development.md)准备桌面和 Rust 依赖。用 Python 3.12 环境安装[独立解码依赖](../.agents/skills/gim-sample-verification/scripts/requirements.txt)。将 `line01` 至 `line06`、`substation01` 和 `substation02` 原包放在 [L1 注册表](../benchmarks/l1)指定位置。下列命令从仓库根目录运行。

```powershell
npm --prefix desktop run validation:prepare
python -B scripts/verify-local-samples.py
```

[本地入口](../scripts/verify-local-samples.py)核对源摘要，在独立的 `tmp/` 子目录中解出测试所需的文件与字节区间，结束时删除副本。输入缺失、摘要不符、指定测试没有执行或断言失败都会使命令失败。远程 CI 不运行此入口。

| 归属 | 验证内容 |
| --- | --- |
| 前端 | 逐个比对 Worker 和 DOM 解析的 MOD，核对拉伸方向与长度、解析边界和实际几何边界，检查冷暖装配的放置指纹 |
| 原生读取 | 从 `demo/lines/line02.gim` 读取完整目录和工程入口 |
| 桌面端 | 写锁下只读复用登记，调用随包 CLI 发布报告，核对超时、摘要不符及取消后已有报告不变 |
| 移动端 | 六个线路包的导入、去重和删除，重建来源索引前后的分页和字节区间与独立解码结果一致 |

## 真实桌面复核

**线路三维复核**　桌面与 Android 分别核对默认地图、切换场景、点塔定位、切回地图及重开工程。对照引用槽和原始矩阵检查导地线端点、串挂点、各腿基础顶面及露高。区分模板示例与实际装配，单项参数测试不能证明同类工程已全部覆盖。纵断面在断链和分叉处应分段，选择塔位同步到主视口。联网测试使用获准的范围，记录地面控制点切换前后差异、离线回退与旧请求取消。大线路分开记录远近景驻留、调度、首个可见实体和内存峰值，开发者复核性能基线。
复核时固定提交、源 SHA、EXE/资产哈希、WebView 环境和缓存初始状态；通过生产入口操作，不暂停解析/编译。

### 跨精度放置核对

按同一 IFC 来源及构件的 GlobalId、ExpressId 对齐 LOD0、LOD1 和 LOD2。逐对象核对单位、累计变换、包围盒和实际可见位置，分别记录偏差。单个构件的误差不能外推到整站，整体平移或拟合也不能替代逐对象核对。

### IFC 连接几何本地门禁

桌面端 `npm run test:ifc-connections-local` 的 Node 分支还用九个放置、四种缩放（含非均匀缩放和镜像）的本地 IFC 用例对照原版与转换 Worker 使用的 Fragments 导入器，核对顶点读取次数和固定模型 ID 下的未压缩产物。远程 CI 仅检查构建适配的文件范围和内容摘要。
Viewer 的连接分块单测使用模拟 API，验证协议、索引边界、分块及堆替换。`npm run test:ifc-connections-local` 用匿名最小 IFC4 和真实 Node web-ifc/WASM 对照完整扫描；追加 `-- --build <当前源码对应的隔离 Benchmark Release 清单>`，在控制器拥有的固定 WebView2 进程中执行同一案例和生产读取器。两者均覆盖六分量、三角形顺序、矩阵、颜色、包围盒、重复/非顺序索引、空对象、归一化、消费等待及真实堆增长。报告保存源、WASM、读取器/案例 SHA、逐部分结果；原生分支另保存浏览器版本、构建和固定运行时指纹。失败退出非零，`nativeWebView2Verified` 仅原生分支通过时为 true，Node 通过保持 false。入口不加入 CI；真实工程连接语义、冷暖及跨机器的完整门禁仍需下列额外证据，不能用一个引擎案例替代：

- 固定被测构建、`web-ifc` / WASM 哈希、WebView2 版本与源 SHA；选择确有连接构件和多块网格的来源，冷开、暖开各保留完整性与错误证据。
- 在本地诊断中，以同一模型、同一 ExpressId/geometryExpressID 和同一变换，对照完整 `GetIndexArray` / `GetVertexArray` 扫描与分块读取。确认 `GetVertexDataSize()` 为 Float32 元素数、指针偏移以字节为单位；逐块比较索引展开后的 position/normal 六分量、三角形数量、变换矩阵与包围盒。
- 覆盖重复/非顺序索引、多块、空几何、消费等待及 WASM 堆增长；读取前后检查数据指针有效性，记录失败对象，不将缺失对象补零。异常索引、非有限值的拒绝规则仍由无样本单测守护。
- 函数、原始 IFC、ExpressId 对照和诊断数据只存 `tmp/`；公开报告仅保留筛选后的计数、误差、可用性及省略说明。性能收益另需同构建身份可核对的固定冷暖样本对照。

### 变电至少覆盖

- 一个物理根、PARTINDEX、嵌套装配、IFC 关联对象的来源/属性/高亮/相机终态。
- A→B、重复 B、搜索、关闭、同进程重开。
- 工程组成/来源切换、来源→整体、分组选择、待归集合、粗表示歧义。
- 自动定位开/关、树/搜索定位、三维单击不移动相机、拖拽超过 5 px 不选择、Esc 清除/恢复。
- 冷/暖的根数、unique DEV、occurrence、几何状态、IFC 顺序与空间索引。
- 重复 STL 大模板按真实引用路径核对位置/法线、零法线回退、剪切/镜像矩阵和颜色，确认共享缓冲不合并 occurrence；不要求源 STL SHA、独立源范围或逐三角源字节复核。冷暖均核对内容摘要、缓存发布、失败数与完整覆盖；超大只按有限坐标和 Float32 精度处理，不以 500 m 作为绝对拒绝线。
- 默认显示不先点树，覆盖已知/未知范围、视野内外、选择/取消、远近切换、失败重试、坏缓存局部修复。

### 线路至少覆盖

- 六包根/F2/F3。
- 共享塔位。
- WIRE/CROSS。
- 塔形预览。
- 搜索。
- 树↔图。
- 缺文件降级。
- 原属性长度与几何长度分列。

### 性能验收

- 必须同时记录 First usable、Current view settled、基础表示完成三个测量里程碑，不能只报首屏。
- 浏览器开发模式与 Release/WebView2 结果分开报告。
- 性能优化须提示开发者本地复核。性能判定遵循 [Benchmark 决策原则](performance/benchmark.md#性能决策原则)：优化开发须有可测的明显提升，功能和正确性修正应避免过大回退并单列具体成本。不设置统一耗时、内存或增长比例验收线，是否接受及复核范围由开发者决定；报告百分比、秒数、绝对耗时和整批耗时之和。导航、几何提交和可见实体绘制分别记录，旧提交时点不能与新可见时点混比。正确性、来源 PARTIAL 和测量缺口分列，软件技术检查不是性能批准。已有证据适用时不重复构建或默认追加矩阵，远程 CI 仅验证工具协议。
- 正式基线先通过 `accept-measurement` 绑定同构建、同机器和同运行时的能力、开销及十轮生命周期证据，再执行 `approve-baseline`；几何内容变化须提供独立网格等价性验证和人工批准记录。命令与证据契约见 [Benchmark CLI](performance/benchmark.md#比较与基线)。

### 当前已覆盖

- 本地真实工程由开发者注册到 `local-tests/` 或 `benchmarks/`；权威结果写入工作区 `tmp/gim-bench/`，`output/` 为默认匿名派生视图；来源、实体、几何和缓存证据分别判读。
- 九工程入口的研究台账守恒、固定案例与来源扫描对照属于不同验收项；旧输出与当前 parser/规则指纹不一致时不能作为通过依据。
- 完整实体/成员/投影金标准尚待建立。
- 生产构建的真实浏览器操作覆盖工程组成/来源、搜索、显隐、精化和工程切换。
- 0.2.5 基线已在 1920×1080、2560×1440 和 Windows 100%／125% 缩放下复核。变电与独立设备覆盖面板收放后的拾取、剖切手柄和两点测距，线路覆盖地图塔位命中。另核对长树滚动、窗口状态恢复、屋面隐藏恢复、楼层过滤和附加 IFC。0.3.0 的插件面板、工程数据视图和巡视改动未重跑完整窗口矩阵；复核范围见[桌面端 UI 规范](desktop/ui.md#窗口与界面复核)。
- 完整九工程路线与性能矩阵仍待复核。
- 旧 0.1.x 九工程冷/暖基线只证明旧构建，不能替代 v0.2 工程实体/三视图链路的原生性能。
- `substation01`–`substation04` 的选择隔离、L2 精化、空间语义与严格 SQLite/几何链。
- 设备样本的源/派生冷开与缓存重开、树/属性/选择、设备→线路→设备切换。
- 线路六包地图、导航、搜索和导出。
- 零 GUID、坏矩阵、异常范围、坏缓存与迟到结果的隔离路径。

### 未覆盖

未关闭的功能缺陷和平台限制见[问题与限制](open-issues.md)。上述测试与抽查记录以各自构建、输入和平台为适用范围。

### 分类与清册

- `npm run test:recognition`：独立 Node 环境的实体识别专项；全量模型和部件、词汇冲突、显式宿主与独立边界，及 TS/Python 一致性。在 Windows Desktop CI 中运行，不启动几何编译和渲染，也不另设独立 workflow。
- `npm run test:local`：对开发者登记的一变、一线、一设备运行原生打开与证据检查；缺样本不计通过。
- `npm run check:engineering-catalog`：检查 JSON 目录、模型/部件词汇命名空间、宿主策略和独立工具副本；TypeScript/Python 行为一致性另由共享来源 DTO 对照测试验证，不能替代真实样本人工核对。
- 模板测试：单独检查组成路径变化不影响清册/来源、清册使用自己的搜索索引、同名实例不合并。
- 完整九工程人工实体边界真值仍未建立。

## 移动端验证

- 基础命令：在 `app/` 运行 `npm test`、`npm run build`。
- 样本测试：先准备本地输入，缺包不允许 skip。
- 覆盖范围：唯一对象、共享塔 occurrence、物理档聚合、跳线排除、完整树可达、原始属性与 HNum 预览、JSON 恢复等价。

### 原生存储门禁

```powershell
cargo test --manifest-path crates/gim-native-core/Cargo.toml
cargo test --manifest-path app/src-tauri/Cargo.toml --lib
cargo test --manifest-path app/src-tauri/Cargo.toml six_native_imports -- --ignored --nocapture
```

最后一条必须实际执行并报告零 skip。

### 设备与系统集成

- 在指定 API/WebView/设备上验证 SAF 导入、权限/定位拒绝、折叠屏与沉浸模式。
- 发布前覆盖塔、档、跨越的树和地图入口及双向选择，验证 HNum 有输入可预览、缺失可降级，以及天地图、OSM、Canvas 的回退链路。
- 模拟器数据不能替代真机性能承诺。

移动端既定真机验收使用 vivo X Fold5 和 line02 或开发者选定的更大线路样本，目标为冷导入不超过 10 秒、合法缓存打开不超过 3 秒。冷开从 SAF 返回选择计时，暖开从点击已有工程计时，终点均为工程树和 Canvas 工程覆盖层可交互。记录连续响应、ANR 和内存，底图网络耗时单列。这项验收由开发者在本地执行，保留相同测试条件下的原始记录。

### Android 发布包验收

[Android 工作流](../.github/workflows/android-ci.yml)的手动发布任务对 ARM64 Release APK 签名并验签。模拟器启动检查使用单独构建的 x86_64 调试包。发布前应在目标设备安装拟发布的签名 APK，核对应用启动、缓存恢复及通过系统文件选择器导入真实工程的结果。

## 证据记录

每个结果记录：

- 输入身份。
- 构建/提交。
- 命令或操作。
- 通过/失败/跳过数。
- 环境。
- 输出位置和边界。

截图只证明可见状态；结束码、JSON 可解析、缓存命中或阶段完成都不能单独证明语义正确。
不得：

- 把 skip 计入通过。
- 把旧构建的结论用于当前构建。
- 用自动居中/整体偏移掩盖坐标问题。
- 用 draw calls 降低代替对象覆盖/坐标验证。
- 把 Worker 墙钟当 CPU 时间，或把工作量变化当单模板提速。

可重复运行材料独立保存，不追加为正文流水。

## 覆盖率与静态检查

远程 CI 的覆盖率只来自不依赖工程样本的单元测试。`desktop/` 下的 `npm run test:coverage` 执行以下下限：

| 范围 | 行/语句 | 函数 | 分支 |
|---|---|---|---|
| `packages/gim-sdk/src/parser/` | 80% | 75% | 65% |
| `packages/gim-sdk/src/semantic/` | 95% | 95% | 90% |
| `packages/gim-sdk/src/{source,geometry,engineering,projection,adapters,shared}/` | 90% | 90% | 80% |
| `gim/`（桌面按归属检查） | 90% | 90% | 80% |
| `app/session/{openProject,projectSourceAcquisition}.ts` | 70% | 80% | 50% |
| `features/substation/application/{substationRuntime,substationOpenStages,substationColdPersistence,substationColdSource}.ts`（合并计算） | 70% | 45% | 70% |
| `features/substation/runtime/{patrolNavigationRuntime,patrolSceneCache,patrolSceneCompiler}.ts` | 65% | 70% | 55% |
| `gim/geometry/xmlModDocument.ts` | 85% | 85% | 70% |
| `services/presentation/viewerUIBinding.ts` | 80% | 50% | 70% |
| `ui/lineProjectView.ts` | 70% | 60% | 65% |
| `ui/{lineMapView,lineMapPainter,lineMapPointer,lineMapRenderer}.ts`（合并计算） | 65% | 65% | 60% |
| `measurement/**` | 60% | 80% | 75% |
| `ui/**` | 70% | 75% | 70% |

`test:coverage` 先用 Vitest 的阈值匹配器检查变电应用层四个模块是否受同一门禁约束，并用低覆盖夹具验证门禁会失败。随后采集 SDK 自有用例和桌面消费者，合并同一源码的 Istanbul 覆盖数据后检查上表八个 SDK 目录。Geometry 与 Engineering 在合并覆盖率中采用与 SDK 独立运行一致的阈值。桌面热点门槛由 Vitest 读取[桌面覆盖率策略](../desktop/coverage-policy.json)执行，线路几何在合并报告中复用同一组数值。SDK 与桌面报告分别在 `output/coverage/sdk` 和 `output/coverage/desktop`，合并摘要在 `output/coverage/coverage-summary.json`。两个采集范围必须非空，SDK 用例在同一命令中只执行一次。
`output/coverage/summary.json` 的 `largestModules` 按可执行行数列出前 20 个模块的行、函数与分支覆盖，供评审比较。现有覆盖率下限仍独立执行。
热点门禁覆盖打开/取消/失败、变电冷开与暖恢复、后台发布、Viewer 重试、线路导航/地图/检查器联动及资源释放。其余层报告覆盖率。Android 的 `npm run test:coverage` 生成 `output/coverage/app/coverage-summary.json`，Android CI 运行该报告步骤，覆盖率仅供查看。`npm run test:presentation-boundaries` 验证边界检查器，`check:engineering-boundaries` 在本地与 CI 检查实际源码。schema 回归验证拒绝不匹配库且保留原表，属性补写回归覆盖显式空、保留、无效属性、混合源及来源读取失败。Android 源详情回归验证有界读取和已观测文件状态变化时的拒绝。

### Python 纯逻辑测试

`python -m unittest discover -s tools/<tool>/tests/unit -p 'test_*.py'` 检查普通值的矩阵、文本、编码、文件名展示及纯 DTO 识别契约。测试按实际 Python 模块命名，例如：

- `tools/gim_device/tests/unit/test_gim_core.py`
- `tools/gim_element/tests/unit/test_standard_sources.py`
- `tools/gim_element/tests/unit/test_standard_recognition.py`
- `tools/gim_element/tests/unit/test_element_core.py`
- `tools/gim_info/tests/unit/test_gimbrowse.py`

CI 自动发现整个 `unit/`，新增模块单元测试不再需要维护文件名白名单。归档、来源装配、指针目录与 GUI 测试放在同工具的 `tests/local/`，仅开发者本地执行；不能把 CI 的发现范围扩大到整个 `tests/`。
其他静态检查（`npm run lint`、`npm run check:version`、`npm run check:engineering-boundaries`）的命令语法与用途见[开发指南](development.md)，本页不重复。
页面 CSP、内联样式和 `unsafe-inline` 的约束不属于本页验证规则，见[平台、安全与发布](architecture/platform.md#安全边界)。

### 线路覆盖率

线路核心的杆塔选型、拓扑、导线、基础和移动预览计入合并覆盖率，门槛为行和语句 85%、分支 70%、函数 85%。桌面线路投影、巡视绑定、XML MOD 组合器和工具栏另有按职责设置的门槛。真实样本、固定 WebView2 和移动真机的证据分别登记。

## 相关文档

- [开发指南](development.md)：环境、命令语法、工作区与临时目录。
- [系统架构](architecture.md)：当前实现机制与跨主题不变量。
- [工程实体模型](engineering/README.md)：工程实体、三视图与目录。
- [性能测试指南](performance/guide.md)：性能口径、冷暖步骤及报告判读边界。
- [样本台账](schema/sample-corpus.md)：样本身份、SHA 与统计。
- [问题与限制](open-issues.md)：未关闭缺陷与已接受限制。
- [平台、安全与发布](architecture/platform.md)：安全边界与页面策略。
- [开发者本地验收](../desktop/local-tests/README.md)：本地入口与跟踪注册表。

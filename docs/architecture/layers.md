# 分层与依赖

本文件回答“代码放在哪里、允许依赖谁”。具体流程见[打开与生命周期](lifecycle.md)，工程实体契约见[工程实体](../engineering/README.md)。

## 目录

- [运行面](#运行面)
- [桌面目录](#桌面目录)
- [依赖规则](#依赖规则)
- [入口与接线](#入口与接线)
- [五组能力入口](#五组能力入口)
- [宿主业务域收敛](#宿主业务域收敛)
- [边界检查](#边界检查)
- [源码包与跨层类型](#源码包与跨层类型)
- [相关文档](#相关文档)

## 运行面

| 运行面 | 入口 | 说明 |
|---|---|---|
| 离线校验 | `packages/validate-cli/`、`packages/validate-core/`、`crates/gim-archive-reader/` | CLI 按实体清册读取原始属性，Core 检查本阶段的必填属性是否有值，并将部件缺项归给所属实体。桌面通过原生命令启动随包 CLI，并通过本地报告读取结果。[模块契约](../../packages/validate-core/README.md) |
| 桌面 Tauri | `desktop/` | 变电、线路、独立设备；Rust 负责 SQLite、SHA、解压和受权读取 |
| Android | `app/` | 线路地图、变电和独立设备浏览。宿主持有 SAF、私有来源与派生缓存 |
| 共享线路三维 | `packages/powerline-viewer/` | 延迟加载的 Three.js 场景层、装配与 Worker、图层及拾取。宿主注入画布、相机、文件访问和会话取消 |
| 共享线路 core | `packages/powerline-core/` | 线路图、领域投影、HNum 预览 |
| 原生契约 | `packages/contracts-native/` | 生成的 v1 命令、DTO、常量和结构化错误 |
| 格式原语 | `packages/gim-primitives/` | 来源文档、KV、FAM 物理记录、数量边界和 MOD 格式解析 |
| 共享原生容器 | `crates/gim-native-core/` | 有界解压、路径与资源配额 |
| Android 导入插件 | `crates/tauri-plugin-gim-import/` | SAF 流式复制与 SHA |
| 测量核心 | `packages/measurement-core/` | 无 DOM、Tauri、Three 依赖的事件、阶段、Trace 上下文、统计与内存契约 |
| 插件接口 | `packages/plugin-api/` | 桌面与 Android 的插件类型；宿主持有注册、取消与释放 |

## 桌面目录

| 目录 | 职责 | 允许依赖 | 不应依赖 |
|---|---|---|---|
| `desktop/src/app/` | 启动、`AppState` 状态聚合 | 会话与组合入口 | 具体 parser 内部 |
| `desktop/src/app/session/` | 工程身份、打开/切换/关闭、选择与释放 | 服务端口、Viewer 清理、共享会话契约 | 跨 Feature 分派与 DOM |
| `desktop/src/app/composition/` | Feature 分派、最近工程与 UI/服务端口接线 | Feature 入口、UI、工程会话 | 格式解析和几何计算 |
| `packages/gim-sdk/` | 五组纯核心；来源、语义、物理目录、表示绑定与投影 | 包内纯模块、gim-primitives | 线路领域、原生契约、desktop/app 宿主、DOM、Tauri、Three/Viewer、DB |
| `desktop/src/engineering/` | 现有消费者的 SDK 出口转发 | 声明的 SDK exports | 核心算法和配置副本 |
| `desktop/src/gim/engineering/` | 现有来源消费者的 SDK 转发入口；来源适配实现与测试归 SDK | SDK exports | 规则副本、Viewer、UI、DB |
| `desktop/src/gim/` | 宿主文件发现、CBM Tree Builder、来源树/索引、IFC 空间语义与平台适配；纯格式解析在 `packages/gim-sdk/src/parser/` | SDK parser/source 类型、共享纯库 | services、viewer、ui；不新增纯 Parser |
| `desktop/src/geometry-compiler/` | MOD/STL 与 DEV 的宿主网格编译 | SDK、Three、登记的宿主格式适配器、测量与工具 | 渲染器、相机、应用编排 |
| `desktop/src/runtime/` | IFC/DEV 计算名额、Worker 请求定时器与释放 | 平台标准库 | 业务状态、Viewer、DOM |
| `desktop/src/viewer/` | Three.js、Fragments、web-ifc 场景渲染、相机与交互 | three、geometry 纯函数、类型 | services、ui、DB |
| `desktop/src/ui/` | DOM shell、三视图、属性、搜索、地图、工具栏 | services 暴露的结果、纯类型、白名单展示选择器 | 数据库、原生 IPC |
| `desktop/src/features/substation/` | 变电打开工作流：application 编排、runtime 冷/暖/IFC/DEV/Spatial/遥测、presentation 导航与选择；专用 Spatial Worker 由变电会话持有 | gim、viewer、bridge、注入的展示端口、services 端口 | 把共享缓存/Worker 协议复制成第二份实现 |
| `desktop/src/features/powerline/` | 线路冷暖打开、解析 Worker 的会话归属、地图与导航投影、视图句柄释放 | 共享线路 core、宿主来源/缓存端口、注入的 UI 端口 | Viewer、直接操作 DOM |
| `desktop/src/features/equipment/` | 独立设备来源准备、导航、节点选择与会话发布 | gim 来源能力、共享 DEV 启动、注入的展示端口 | 其他 Feature 的内部模块、直接操作 DOM |
| `desktop/src/infrastructure/workers/` | 工程 Worker 入口、协议、传输与请求释放；各客户端使用 runtime 请求表 | Worker 安全的编解码、工程计算处理器和测量端口 | Feature、应用组合或渲染 |
| `desktop/src/infrastructure/cache/` | 工程来源、实体、导航与物理目录的 v1 编解码及会话持久化 | 领域投影契约、原生缓存端口 | Worker 客户端、Feature、应用组合或渲染 |
| `desktop/src/infrastructure/native/` | 工程路径授权、源文件与缓存条目读写、原生解压载体、v1 错误映射及会话守卫 | 生成契约、Tauri invoke、宿主路径解析和测量 | UI、Viewer、Worker 客户端、业务 Feature |
| `desktop/src/services/` | 按 `engineering/`、`dev-geometry/`、`selection/`、`presentation/`、`project/`、`plugins/` 划分的宿主服务 | gim、viewer、bridge、注入的展示端口 | Feature 运行模块、在根目录平铺实现、复制领域识别规则 |
| `desktop/src/shared/` | 宿主共享类型、状态槽与格式化接口 | 类型、共享纯函数、已登记的 GIM 格式化选择器 | Viewer、Feature 或应用运行时值依赖 |
| `desktop/src/utils/` | 日志、异步、调度与产品计时工具 | 宿主纯工具；产品计时的测量订阅适配 | 通过通用工具引入其他测量运行时 |
| `desktop/src/config/` | 功能与调试开关 | 无 | 业务状态 |
| `desktop/src/measurement/` | 宿主与 Worker 探针、产品证据、Trace/Profile/GPU 采样适配 | measurement-core、只读运行时快照 | 把测量状态变成产品业务状态 |
| `desktop/bridge/` | 生成契约出口、SQLite 索引/设置、文件选择与专用缓存封装 | `@tauri-apps/api`、逐文件登记的传输端口 | UI、Viewer 及未登记的宿主入口 |
| `desktop/src-tauri/src/` | SQLite、SHA、解压、文件校验 | Rust crates | 前端状态 |

完整目录如下（各目录的允许依赖见上表）：

```text
desktop/src/
├── app/                 # 启动 / session / composition
├── config/              # 功能与调试开关
├── engineering/         # SDK 包出口转发（仅保留有消费者的入口）
├── features/
│   ├── substation/      # application / runtime / presentation
│   ├── powerline/       # application / runtime / presentation / diagnostics
│   └── equipment/       # application / runtime / presentation
├── geometry-compiler/   # 宿主网格编译与材质
├── gim/                 # 宿主文件发现、CBM 与 IFC 空间语义
├── infrastructure/      # workers / cache / native
├── measurement/         # 探针、Trace/Profile
├── runtime/             # 计算名额与 Worker 请求表
├── services/            # 跨域服务与展示端口
├── shared/              # 宿主共享契约与状态槽
├── ui/                  # DOM 与交互
├── utils/               # 日志、调度、计时
└── viewer/              # 场景、相机与渲染
```

Benchmark 注册表位于根目录 `benchmarks/l0|l1|l2/`，CLI、Trace/Profile 与无样本协议测试位于 `desktop/scripts/benchmarks/`，本地功能夹具位于 `desktop/tests/`；权威报告在 `tmp/`，`output/` 默认只保存匿名派生视图（非匿名 survey 例外）。这些目录不承担应用运行时业务逻辑。

Worker 跟随计算所有者。基础设施持有工程传输与巡视资产构建，Viewer 持有 IFC 表示与转换，变电和线路 feature 持有各自的解析与空间索引，DEV 编译由共享几何服务持有，测量 Worker 负责采样。各端通过统一测量包装创建 Worker，工程会话负责取消任务并释放客户端。

IFC 独占名额与 DEV 并发上限作用于整个桌面进程。工程身份失效时同步清除 IFC 完成标志；旧任务释放物理名额时只唤醒队列，只有当前工程的任务可以登记完成。

## 依赖规则

UI 可消费只读的稳定来源 ID 查找、路径格式化、空值判断及几何诊断文案等展示选择器；允许的模块/符号逐项登记在 `check-engineering-boundaries.mjs`。原始文本解析、FAM 来源与连接归属由 SDK 核心、services 和 gim 按各自契约提供。Powerline Feature 负责线路地图及导航投影。新增纯函数不自动获得 UI 导入权限，不能用“纯函数”放宽整个 parser 或 Viewer 模块。

1. 新增分类规则放在 [SDK Semantic Core](../../packages/gim-sdk/src/semantic/) 及[实体目录](../engineering/catalogs/README.md)。领域分类使用适配后的证据，桌面 `engineering/` 只保留有生产消费者的包出口转发。SDK Parser 只消费登记的 `@gim/gim-primitives` 格式入口。
2. `gim/engineering/` 是适配层。它只把来源事实转成 `ObjectEvidence`、`SourceRecord`、`SourceGraph` 和空间上下文；`SourceRecord` 可保留原始字段，但领域层不解析格式。
3. `services/engineering*` 编排工程计算、快照发布、缓存和表示绑定；Worker 通信与请求释放由 `infrastructure/workers/` 管理。工程类别继续由 SDK 判断。
4. `viewer/` 只消费 `SourceGeometryOccurrence`、模板和 IFC 对象。几何编译器不接收工程组成分组，也不按实体名称选择 LOD。
5. `ui/` 不直接访问数据库或原生 IPC；最近工程、缓存管理和工程打开均通过 `services/project/projectCacheService`、`services/project/gimOpenCore` 等入口。`engineeringTreeView` 只渲染投影结果并回调选择服务。
6. 重依赖按需动态 import：入口和 `openProject` 不静态引入 Three.js、web-ifc、MapLibre；IFC、几何、地图和工程实体 Worker 各自分包。Vite 生产构建从 HTML 入口检查生成块的静态依赖闭包，发现 Three.js、web-ifc 或 MapLibre 即失败。
7. 读取语义和提交状态必须由会话/请求守卫控制；UI 不能直接改写缓存版本、解析器结果或场景所有权。

### 已知边界例外

`DevRepresentationHint` 已是纯类型，Viewer 可以共享地址契约。services 将整体成员转换为 `shared/representationSelection.ts` 的渲染范围：DEV root、IFC model/expressId、请求 ID 与有效性守卫；Viewer 不读取实体快照或 `engineeringSelection`，DEV LOD 的根显隐也消费此中立范围。细部可见性由 services 计算并通过回调应用。

自动空间细化位于 `services/engineering/compositionSpatial.ts`，接收显式范围和投影证据，输出路径与推断标记。

既有 IFC loader/runtime 仍直接使用 bridge 的缓存/运行时适配器；`ifcBimLoader.ts` 的 `ifcLodCache`、`ifcRegionalRuntime.ts` 的 `ifcLodCache` 是边界检查中的精确例外，不放宽为整个目录通行。

Bridge 使用 `invokeTimed`、二进制 envelope 以及后台错误报告三个宿主传输端口，允许位置由 `check-engineering-boundaries.mjs` 按调用文件登记。同一检查器约束共享展示选择器、产品计时与测量的接点、配置、测量和 SDK Parser。

## 入口与接线

大型服务和数据库入口的内部职责、资源所有权与兼容导出见[运行时与数据库模块](runtime-modules.md)。

```text
bootstrap
  ├─ viewerShell（空态、最近工程、菜单、属性抽屉）
  ├─ selectionToolbar（自动定位、清除选择）
  ├─ app/session/openProject + app/composition/projectRuntimes（文件打开与 Feature 分派）
  │    ├─ features/substation（语义、IFC、DEV、Spatial）
  │    │    └─ engineeringService（来源/实体/导航 Worker）
  │    ├─ features/equipment（设备来源与导航）
  │    │    └─ geometryOnlyRuntime（与纯 DEV 变电共用）
  │    └─ features/powerline（线路冷暖打开、导航投影、地图会话）
  └─ viewerUIBinding（选择/高亮/相机/属性路由）
```

组合根将项目树、属性检查器和线路展示端口接入各自实现。服务提供来源地址、投影及选择回调，UI 负责 DOM、分页和交互，工程关闭时释放视图句柄。

Viewer 与地图按需加载。属性引用由当前工程路由到相应的来源或实体，迟到的读取和地图创建结果由请求所有者丢弃。

通用 UI 模块 loader 已删除。`SelectionPresentation` 接收选择意图、只读属性模型与有效性回调；`DiagramPresentation` 返回绑定释放器；`LinePresentation` 返回视图句柄并由 SessionScope 持有；`ProjectOpenPresentation` 管理浏览器选择器、按钮与输入框。

惰性 UI import 留在 UI 实现，services 不请求 UI 模块或操作 DOM。边界脚本拒绝旧 loader 的直接调用、显式别名和字符串属性访问，传入非字面量键同样会被拒绝。门禁同时检查 DOM 写入及未声明共享包导入。

独立设备打开使用显式 `EquipmentPresentationPort`：服务提交工程身份、导航树、选择回调与会话 signal，UI 的 `equipmentProjectView` 负责工程栏、导航 DOM、搜索、空态及设备状态栏；端口返回仅属于该视图实例的释放器。

旧释放器不能移除新导航。设备运行时不访问 DOM 或 `loadPresentation`，边界脚本单独禁止其退回通用 UI 模块加载器和旧 DOM 适配器。通用加载遮罩保留 `gimOpenCore` 公开入口，内部只转发加载展示端口；DOM、进度格式和计时器均属于 UI。

工程状态按资源所有者释放，根字段的所有权登记与数量预算由架构门禁核对。

- 工程对象与来源分别维护实体快照、物理目录及就绪状态。几何读取可先于语义完成，提交前由各自的会话守卫确认身份。
- 选择所有者统一取消请求并清除高亮。Viewer 释放渲染资源，导航所有者恢复相机与视图状态。
- IFC 会话注册表管理模型身份和区域运行时，属性与缓存所有者负责各自的重置。UI 通过服务端口订阅结果。

共享包通过 package.json 声明依赖和 package exports 访问。名称、KV、资源限制和文本 MOD 解析使用 `gim-primitives` 的入口，线路跨越、属性和图类型使用 `powerline-core` 的入口。桌面 `lineCbmParserCore` 和 `lineMapData` 负责初始化日志接点。SDK 各公开入口、稳定性及支持工具链以 [SDK 使用说明](../../packages/gim-sdk/README.md) 和 [API 清单](../../packages/gim-sdk/API.md) 为准。独立消费者测试安装实际 tarball，验证 ESM、声明与 Worker 数据移交。生产代码沿声明的包出口访问。

## 五组能力入口

桌面应用通过 `@gim/gim-sdk` 的 source / semantic / geometry / engineering / projection 五个能力出口、source-adapter 接线以及 parser 基础入口。

桌面服务通过 SDK 的公开能力入口调用来源归一化、独立物理目录和矩阵组合。多个消费者共用的 `gim/engineering/source.ts`、`engineering/representations.ts` 和 `gim/engineering/projection.ts` 分别转发来源收集、实体与表示绑定和三视图投影。

宿主 Worker 和工程装配通过这些入口接线；SDK 内部按八个顶层目录组织——格式语法、原始值与诊断位于 `parser/`，来源图和原始事实位于 `source/`，候选解释和归属位于 `semantic/`（词典在 `semantic/catalog/`），几何地址位于 `geometry/`，绑定在 `engineering/`，只读投影在 `projection/`，来源适配在 `adapters/`，中立契约在 `shared/`；位置提示由几何能力显式提供。

SDK 发布构建检验各入口的运行时依赖闭包。

[Source Core](source.md) 定义文档、FAM 索引和两类 occurrence 遍历的所有权及会话边界。

SDK 的实现及模块测试归 `packages/gim-sdk/src/`。桌面与 Android 共用 SDK Source 的 IFC 单模型空间扫描及对象、空间类型；各宿主负责文件读取、运行时和跨模型索引。桌面与 Vitest 使用 gim-source 条件读取当前源码，默认包 import 消费构建后的 ESM。

构建按八个顶层目录为模块分配能力角色（`semantic/catalog/` 为词典角色），未知路径直接失败；运行时和类型依赖闭包都只能包含该入口允许的角色。SDK 包清单仅公开根入口与七个能力子路径。桌面分层门禁直接拒绝内部路径，隔离消费门禁核对包清单的完整出口集合。

`core-boundaries.mjs` 补充职责检查：投影和绑定不得导入分类器/归一化运行值，几何入口和目录不得消费语义主归属。中立类型允许共享；SDK 的裸包出口和能力别名同样参与依赖检查，UI/Viewer 的 SDK 运行值调用经服务端口接线，展示格式器保持精确登记入口。负向用例纳入 `test:presentation-boundaries`。入口不意味着五个独立进程或串行执行，几何仍可先于实体完成。

## 宿主业务域收敛

`desktop/src/services/` 承载跨域选择、工程构建、共享几何运行时和展示端口。目录清单见「桌面目录」，这里只约束纵向工作流的迁移顺序与所有权：

约束：

- 变电打开工作流已迁入 `features/substation/{application,runtime,presentation}`；专用 Spatial Worker 由变电持有，并复用 runtime 请求表。Spatial v1 编解码归 `infrastructure/cache/`。DEV 资源遥测由变电与独立设备共同使用，归共享服务。
- 每次只迁一个纵向工作流，先固定其输入、输出、会话守卫和资源释放器，再移动文件。
- `packages/powerline-core/` 是独立可复用线路能力包，不并入 `features/powerline`；桌面 feature 只保留应用编排、宿主状态和展示接线。
- 线路专属缓存恢复与发布、MOD 来源读取归 `features/powerline/runtime/`。线路地图、导航、属性索引和检查器投影归 `presentation/`，悬链线与关系诊断归 `diagnostics/`。UI 经组合根注入的端口请求 MOD 来源。
- 工程 Worker 的入口与传输编解码位于 `infrastructure/workers/`。共享请求表位于 `runtime/workerRequests.ts`，由每个客户端实例释放。工程派生缓存的共享编解码和读写归 `infrastructure/cache/`，工程文件传输由 `infrastructure/native/` 提供。SQLite 索引和设置命令由 bridge 接线。
- DEV 几何运行时由变电和独立设备复用。DEV 计算池和 GLB 模板管线随共享运行时管理，因为它们共同持有几何调度、传输预算和模板释放契约。缓存管理界面继续通过应用服务读取工程缓存摘要。

## 边界检查

桌面和 SDK 的每个顶层目录必须登记运行值与额外类型依赖。动态导入也受层方向检查；文件和符号白名单进一步收紧个别通道。运行值依赖图包含延迟导入和模块 Worker 入口，出现环时门禁失败。Worker 入口在独立执行环境中运行，宿主首屏的静态依赖检查不沿该边加载渲染库。运行 `node scripts/check-engineering-boundaries.mjs --list-dependency-cycles` 可在桌面目录查看含延迟或类型边的相对导入环路径。

历史大函数可在 `desktop/` 运行 `node scripts/check-function-size.mjs --list-debt` 按文件和函数查看。变更门禁按 Git 基线比较每个函数的行数和分支，新增超限或存量超限增长时失败。

改动后至少确认：

执行 `desktop/` 下的 `npm run check:engineering-boundaries` 自动检查纯领域、来源和 Viewer 边界，以及桌面源码与 bridge 的共享包出口；Windows CI 同步执行。

- `engineering/` 没有 import `gim/`、`viewer/`、`ui/`、`services/` 或 `@desktop/database`；
- `gim/` 没有 import `services/`、`viewer/`、`ui/`；
- `ui/` 没有 import `@desktop/database` 或 `@tauri-apps/api`；
- 新增缓存/协议常量只在对应域服务中定义，并由[缓存域](caches.md)登记；
- 分类规则变化先改目录/领域测试，再改 UI 展示。

线路导航的数据装配位于 `features/powerline/presentation/lineNavigationProjection.ts`，不依赖 DOM、AppState 或平台 IO；搜索 DTO 位于 `shared/searchTypes.ts`。`ui/lineNavigationTreeView` 负责按需渲染、展开和交互，返回幂等 destroy 句柄。工程会话持有地图与树的展示句柄，释放只作用于对应视图代次。

线路属性分桶、来源关系与 HNum 预览格式化由 `features/powerline/presentation/lineInspectorProjection.ts` 提供；字典与纯字符串格式化在 `services/presentation/propertyPresentation.ts`，DOM 引用事件桥保留于 UI。

地图唯一坐标工作集、Mercator 计算与导线样式语义由 `features/powerline/presentation/lineMapGeometry.ts` 提供。三者无 DOM、AppState、平台 IO 依赖。线路工程视图返回有代次保护的 `destroy()` 句柄，并由会话登记释放地图、导航、搜索及设置监听；旧句柄不得销毁新视图。

- 属性抽屉的页签、FAM、IFC 与概览 HTML 位于 `services/presentation/inspectorMarkup.ts`；UI 持有 DOM、Canvas 句柄和取消代次，纯模块只接收值与回调。
- 线路地图的导线路径、命中距离和塔位分类位于 `features/powerline/presentation/lineMapGeometry.ts`；分帧预算位于 `features/powerline/presentation/lineMapStages.ts`。
`ui/lineMapView.ts` 负责线路地图的 DOM、相机和实例释放。`ui/lineMapRenderer.ts` 持有分帧任务和相机投影缓存，`ui/lineMapPainter.ts` 绘制工程覆盖层并保留 Canvas 模式的塔位屏幕快照。`ui/lineMapPointer.ts` 负责选择、光标与塔位提示，Canvas 手势监听仍由 `ui/lineMapCanvasInput.ts` 持有。塔位和导线命中计算位于 `features/powerline/presentation/lineMapHitTesting.ts`，与绘制使用同一条导线屏幕路径。销毁实例后，迟到的绘制、定位和交互回调均被拒绝。
线路底图按钮和配置状态由 `ui/lineBasemapControls.ts` 渲染；`lineProjectView` 只连接当前地图实例、切换回调和清理代次。

## 源码包与跨层类型

桌面与 Android 的内部共享包通过各自 package.json 的 exports 消费，随宿主编译 TypeScript。独立 Node SDK 与 Validate CLI 使用构建产物。桌面与 Android 插件面板都以宿主提供的 `PluginProjectContext` 和来源会话代际为作用域。签名包和业务请求由各自原生插件宿主管理；桌面凭据由 Windows DPAPI 封装，Android 由设备 Keystore 保护。

UI、features 和 services 可用 type-only 引用 AppState；新增读取应优先依赖使用到的状态域或窄接口。线路 UI 可消费已登记的 features/powerline 展示选择器。桌面 SDK 转发文件只承担已有调用点的命名转发，最后一个调用点改用 SDK 公共出口时一并删除。

桌面 `geometry-compiler/` 负责 DEV、MOD、STL 的宿主几何编译。XML MOD 的格式语法由 SDK Parser 提供；DOM 转换、工程内文件查找及宿主网格 IR 经过按路径登记的适配器。STL 直接使用 SDK Geometry 出口。Worker 和 Viewer 共同使用带材质的 Three 几何及 CSG 后端。场景交互、相机控制和 WebGL 渲染器归 Viewer。编译层门禁检查反向依赖和渲染器入口。

## 相关文档

- [系统架构](../architecture.md)
- [打开与生命周期](lifecycle.md)
- [缓存域](caches.md)
- [运行时与数据库模块](runtime-modules.md)
- [开发指南](../development.md)
- [工程实体模型](../engineering/README.md)

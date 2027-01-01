# 启动优化评审（0.3.2）

本页记录开发者指定“冷启动低于 10 秒、暖启动低于 3 秒视为完全达标，不再继续比较”后的评审结论与剩余方法。它是本轮评审口径，不改写[测量验收](measurement-and-acceptance.md)的通用规则，也不构成自动基线批准。

## 口径

- 桌面现有计时从发起打开工程起算，不含进程启动。
- 首次可见按实体进入有效视口并提交绘制计时，不等待 GPU 完成；工程树就绪和完全结算分开记录。完全结算包含缓存与后台终态，并带 3 秒静默窗口，不能当作打开延迟的同义词。
- 达标即停止继续优化该口径，不为了进一步比较而追加试验；未达标口径继续按证据定位。

## 现状判定

| 平台与口径 | 当前证据 | 判定 |
|---|---|---|
| 桌面冷开 · 首次可见 | 参考基线 L1 变电 `5.876–14.139` 秒、L0 变电 `2.809–27.675` 秒；最新 `500-B1-2` 单次空数据目录诊断 `9.340` 秒，仅用于确认写入与恢复链路 | 未证明全量低于 10 秒，不能按单例宣布完全达标 |
| 桌面冷开 · 工程树 / 完全结算 | 参考基线 L1 导航 `20.273–65.334` 秒、结算 `24.492–69.664` 秒；L0 最高分别 `84.110` / `103.466` 秒 | 未达标，继续优化 |
| 桌面暖开 · 首次可见 | 六站同代场景页复测的全站可见逐站为 `1.3869–2.5525` 秒，首次有效视口几何合计 `11.239` 秒；旧全量 L0 参考为 `0.990–4.077` 秒，仍有超过 3 秒的样本 | 六站全站基础可见全部低于 3 秒，该口径停止比较；全量尚未证明，需按新构建复测 |
| 桌面暖开 · 工程树 / 完全结算 | 六站工程树就绪合计 `70.781` 秒、结算合计 `91.518` 秒；结算含 3 秒静默窗口与轮询 | 未达标；按完全结算追求 3 秒会改变测量口径，不采用 |
| Android | 目标是冷导入不超过 10 秒、合法缓存打开不超过 3 秒；目前只有模拟器与浏览器记录，没有 X Fold5 冷/暖真机记录 | 未验收，不能引用桌面数据代替 |

证据来自 [README 的性能基线](../../README.md#性能基线)、[Windows 参考基线](baseline.md)、[六站暖开与首视图验证](../../research/geometryCore/高精度首视图与交互验证.md)与[全站阶段实施记录](../../research/geometryCore/变电全站阶段实施记录.md)。六站结果是一轮观测，未冻结为正式基线。

## 已在达成范围内，不再比较

- 最新六站的全站基础可见已低于 3 秒；首次有效视口几何合计用于工作量核对，逐站首次可见保留在本地私有报告。这六站该口径不再追加优化或比较。
- 场景页按来源与空间目录读取、视域公平调度、首视图按投影预装配 L1/L2、只对确认的小微孔延后开洞、离屏 GPU 缓冲按绘制回执释放、大型原生响应分页与暖开索引分批准备均已实现；不再作为新方案重复立项。

## 优化方法状态

按收益与风险排序；收益未在最新分阶段测量中单独归因，不虚报秒数。第 2、6、7 项已实现并有定向回归，尚未完成同构建真实样本对比；其余项目待实施。

1. **冷开复用首轮 IFC/DEV 产物生成站级场景缓存。** 当前首屏完成后才启动建站缓存，且会再次按路径读取 IFC 并在 Worker 中 `addFile`，DEV 也重新遍历。让首轮转换同时交付场景页所需块，DEV 复用已编译模板，但固定参考相机、质量策略、来源凭据和覆盖核对保持不变。涉及 [stationScene.ts](../../desktop/src/ui/stationScene.ts)、[stationCompile.ts](../../desktop/src/services/project/stationCompile.ts)。高收益、高风险，需核对峰值内存、取消与失败隔离。
2. **暖开内部语义结果只校验一次（已实现）。** 缓存命中且在 Worker 内通过严格导航校验的结果带上 prepared 标记；宿主仍校验传输编码、图帧、来源范围、会话和取消，只跳过第二次导航结构遍历。未标记的内存传输、磁盘解码与外部输入保持完整校验。涉及 [engineeringWorkerCache.ts](../../desktop/src/services/engineering/engineeringWorkerCache.ts)、[engineeringWorkerTransport.ts](../../desktop/src/infrastructure/workers/engineeringWorkerTransport.ts)、[engineeringNavigationCache.ts](../../desktop/src/infrastructure/cache/engineeringNavigationCache.ts)。直接针对仍慢的工程树就绪。
3. **暖开语义恢复前移并与场景读取重叠。** 当前场景读取完成、暖核心恢复 CBM/导航 UI 后才启动工程语义；工程 Worker 内还会先等物理几何目录。验证缓存有效后即启动暖核心与语义恢复，文件句柄独立交付，物理目录继续由 `sourceGeometry.ready` 门控，展示阶段汇合。涉及 [substationRuntime.ts](../../desktop/src/features/substation/application/substationRuntime.ts)、[substationWarmCore.ts](../../desktop/src/features/substation/runtime/substationWarmCore.ts)、[substationOpenStages.ts](../../desktop/src/features/substation/application/substationOpenStages.ts)、[engineeringService.ts](../../desktop/src/services/engineering/engineeringService.ts)。中风险，需限制并发抢占与内存峰值。
4. **冷开把渲染器与 DEV 启动移出完整核心解析的等待链。** 当前冷开先等 CBM、FileDevRelation 与导航 UI 完成，再初始化 Viewer 与 DEV。可把“创建 Viewer/DEV 池”拆成独立阶段，在来源身份确认后与 IFC 发现、目录构建并行；IFC 队列只等 IFC 清单与排序，导航 DOM 仍按真实提交时刻记录。涉及 [substationOpenStages.ts](../../desktop/src/features/substation/application/substationOpenStages.ts)、[substationColdCore.ts](../../desktop/src/features/substation/runtime/substationColdCore.ts)、[substationIfcRuntime.ts](../../desktop/src/features/substation/runtime/substationIfcRuntime.ts)。高收益、高风险。
5. **建站缓存阶段并行提交 IFC 与 DEV。** 当前场景 Worker 单 `ack` 使 IFC 完成后才遍历 DEV。改为带请求 ID 与完成计数的协议，只有两类工作都完成才 `save`，保留来源根数、IFC 文件数和固定质量策略校验。涉及 [stationCompile.ts](../../desktop/src/services/project/stationCompile.ts)、[stationScene.ts](../../desktop/src/ui/stationScene.ts)、[stationScene.worker.ts](../../desktop/src/services/project/stationScene.worker.ts)。这是第 1 项的过渡性小改，中风险。
6. **首次组成投影去掉固定 500 ms 防抖（已实现）。** 此前没有已发布投影时立即执行首轮，只有后续连续空间更新保留 500 ms 防抖。涉及 [compositionProjectionService.ts](../../desktop/src/services/engineering/compositionProjectionService.ts)。低风险，主要影响导航缓存不完整或补建路径。
7. **工程树搜索文本按需规范化（已实现）。** `searchText` 已在投影阶段生成，树渲染不再预先小写化全部行；标题/副标题索引延迟到首次搜索并在同一导航数据上复用。涉及 [searchBox.ts](../../desktop/src/ui/searchBox.ts)、[engineeringTreeView.ts](../../desktop/src/ui/engineeringTreeView.ts)。低风险，只改渲染与输入前成本，不能记为数据就绪收益。

## 不采用的捷径

- 不把“暖开完全结算低于 3 秒”作为实现目标：3 秒静默窗口已经占据预算，只能通过改口径或提前结算得到，违反[测量验收](measurement-and-acceptance.md)。
- 不靠少加载对象、改变 LOD 覆盖、隐藏 PARTIAL、减少缓存写盘或移除来源校验制造提速。
- 不在热路径增加全文件哈希、逐顶点审计或重复完整序列化；资源仍按现有有界校验与取消规则核对。
- Android 先完成同构建真机冷/暖阶段测量，再据分阶段证据选优化，不从桌面结果外推。

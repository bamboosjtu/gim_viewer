# 性能经验与门禁

排查工程打开缓慢时，先按[启动指标](startup-metrics.md)区分首次可见、基础几何齐备、工程树就绪和完全结算，再用 [Windows 性能参考基线](baseline.md)核对构建和样本。单个来源耗时异常时，参见[变电冷开回退排查](../development.md#变电冷开回退排查)。

- 修改代码前，按[性能门禁](gates.md)核对工作量、覆盖范围和依赖方向。
- 采集数据时，按[性能测试指南](guide.md)选择冷暖路线，使用 [Benchmark CLI](benchmark.md)生成报告。

## 方向索引

| 方向 | 文档 | 主要防止什么回退 |
|---|---|---|
| 原生解压与存储 | [native-extraction.md](native-extraction.md) | 回到低吞吐解压、海量小文件/逐条 IPC、重复解包 |
| 来源读取与索引 | [source-io.md](source-io.md) | 重扫全包、重复读/解析、串行准备阻塞无关根 |
| 首屏与生命周期 | [startup-first-frame.md](startup-first-frame.md) | 几何等待完整语义/校核/落盘，白屏却报交互完成 |
| 实体与视图投影 | [engineering-and-projections.md](engineering-and-projections.md) | 重分类重编几何、展开树重建工程、复制属性 |
| DEV 几何与 LOD | [geometry-and-lod.md](geometry-and-lod.md) | 丢设备换速度、默认 L2、分治后不等价 |
| IFC 与空间语义 | [ifc-and-spatial.md](ifc-and-spatial.md) | 重开整源、全量资源当产品、无界顶点复制 |
| Worker 与内存 | [workers-and-memory.md](workers-and-memory.md) | 盲目加线程、结果积压、空闲池/回调保留大对象 |
| 序列化与传输 | [serialization-and-transfer.md](serialization-and-transfer.md) | 大字符串、多份缓冲、错误零复制、同步主线程编码 |
| 缓存与持久化 | [cache-and-persistence.md](cache-and-persistence.md) | 暖开回到冷计算、整批失效、先写盘后显示 |
| 绘制与交互 | [rendering-and-interaction.md](rendering-and-interaction.md) | 静态重绘、矩阵重算、全 Mesh 拾取、不安全捷径 |
| 校验成本 | [validation-cost.md](validation-cost.md) | 无理由 hash、反向核对源 STL、重复扫描 |
| 测量与验收 | [measurement-and-acceptance.md](measurement-and-acceptance.md) | 口径变更伪收益、缺采样当零、自动批准基线 |
| 线路与移动端 | [line-and-mobile.md](line-and-mobile.md) | 拉入桌面重依赖、逐节点入库、伪暖恢复、重复地图工作 |

## 如何判断性能收益

调用次数、等待关系和传输字节数可以解释瓶颈。整站耗时与内存变化需要在同一环境、相同工作量下比较冻结构建。研究实验、其他引擎的读数和单元测试不能代替开发者的本地测量。

## 单一权威

- 性能是否接受、复测范围、认可基线：开发者决定。
- 无样本契约与依赖方向：现有 CI 和[验证](../validation.md)。
- 性能原则和比较字段：[performance-policy.mjs](../../desktop/scripts/benchmarks/performance-policy.mjs)，契约固定 v1。
- 缓存域、失效范围及实现预算：[缓存域](../architecture/caches.md)；预算不等于进程峰值或验收目标。
- 当前未关闭缺陷：[问题与限制](../open-issues.md)。本目录不把未验收项改写为通过。

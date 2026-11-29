# DEV 几何运行时

本文件描述变电/独立设备的 DEV/PHM/MOD/STL 编译、放置、LOD、Worker 和缓存。XML primitive 的字段表见[XML primitive](../schema/xml-primitives.md)，容器与 DEV/PHM 格式见[几何模型](../schema/geometry-model.md)。

## 目录

- [从来源到 occurrence](#从来源到-occurrence)
- [模板与放置](#模板与放置)
- [MOD/PHM 与 primitive](#modphm-与-primitive)
- [STL 与 GL](#stl-与-gl)
- [LOD 与调度](#lod-与调度)
- [Worker 与预算](#worker-与预算)
- [缓存与失效](#缓存与失效)
- [状态与诊断](#状态与诊断)
- [性能与边界](#性能与边界)
- [相关文档](#相关文档)
- [普通浏览路径的检查边界](#普通浏览路径的检查边界)

## 从来源到 occurrence

DEV 几何不接收工程组成或旧展示树节点，只接收来源图产生的 `SourceGeometryOccurrence`：

```text
CBM 物理根
  → DEV 实际装配（SUBDEVICE，逐边矩阵）
  → PHM 递归（按扩展名，逐边累积）
  → MOD/STL/GL 叶
  → 每个真实引用路径一个 occurrence
```

- 模板身份使用规范化 DEV 路径；实例身份包含根 occurrence 与装配/引用路径。
- 同一模板在多个路径出现时分别放置；不能用一个全局 visited 集合删除合法重复。
- `PARTINDEX` 与 `DEV_SUBDEVICE` 是语义投影，不产生第二个几何 seed；身份通过 `OBJECTMODELPOINTER` 在真实子树内关联。
- 源矩阵无效时保留原文和“位置待确认”诊断，不自动居中或拟合。

DEV parser 对错误长度、空值、非有限数、非仿射/退化矩阵和同块冲突值保留路径、行号与原值；缺失矩阵仍按约定使用单位阵。可显示来源按单位阵降级时，GLB 诊断与缓存模板 metadata 保留问题，状态为 partial，并显示“位置待确认”。引用槽位有歧义时不选择任意目标；因此没有可用几何的来源按 source-invalid 失败，不能保存为正常 empty。该检查仅针对读取中已有的 16 项矩阵和字段，不增加顶点审计或全文件 hash。

MOD Entity 的无效矩阵回退单位阵时，GLB 保留可绘制几何与位置诊断，并以 partial 保存。模板恢复与原始几何加载都展示该降级状态。

## 模板与放置

模板由 Entity、DEV/SUBDEVICE、PHM 逐边 TransformMatrix 和 primitive 组成，尺寸/平移原始单位为 mm。场景统一 `0.001` 缩放到米。

放置链：

```text
projectSourceToViewer × CBM 累计矩阵（平移转米） × 本地装配矩阵
```

- 冷编译和暖恢复使用同一放置函数；不能对暖缓存再整体偏移或重新居中。
- 共享模板的 geometry/material 不可按 occurrence 修改；placement 保留为节点矩阵。
- 烘焙镜像时修正三角形绕序；保留矩阵的 STL occurrence 使用渲染器的行列式处理，不再烘焙翻转。加载 GLB 后恢复原始矩阵并冻结，避免 TRS 分解丢失剪切。
- 首个 IFC 的真实坐标锚点是场景基准；DEV 编译可早于锚点，场景提交等待锚点。

### 来源/装配索引、两条流水线与表示绑定

工程实体、几何编译和模型树是三个不同粒度，不能强制共用同一个 GLB 身份：

```text
GIM 原始文件
      │
      ▼
Source / Assembly Index
      │
      ├───────────────┐
      ▼               ▼
工程语义分析        几何编译
EngineeringEntity   GeometryAsset（来源模板复用）
      │               │
      └───────┬───────┘
              ▼
      RepresentationBinding（EngineeringRepresentationIndex）
              │
              ▼
          模型树投影
```

- 几何资产按**来源 DEV 模板**复用；同一模板的多个 occurrence 只改变 placement，不复制或按工程实体重新编译。
- 工程实体只拥有来源成员和业务身份；它可以通过多个 occurrence / 多个模板表示，但不能直接等同于一个 GLB。
- `EngineeringRepresentationIndex` 由来源归属和物理 occurrence catalog 独立连接，保留 `sourceId`、DEV `rootOccurrence/assemblyPath/devPath` 或 IFC `modelId/expressId`；绑定不生成新的几何身份。
- 模型树读取语义与表示索引的投影；切换视图、搜索和选择不能反向改变几何模板键。
- 单 occurrence 与多 occurrence 都走同一条 DEV 模板路径；不再创建实体级 GLB bundle，也不存在 `entity-glb-v1` 持久化域。


## MOD/PHM 与 primitive

DOM 与 Worker 通过相同的 SDK Raw Parser 读取变电 XML，工程入口显式选择 `project-column-major`。长方体、圆柱按标准尺寸解释并在实际请求的 LOD 编译局部毫米网格。缓存叶子的缓冲只读，宿主在实例副本上烘焙变换并处理镜像。混合文档的隐藏操作数通过文档内唯一 ID 参与原有轮廓或精确 CSG 求值。

- MOD 为 `Device/Entities/Entity` XML；每个 Entity 有可选 TransformMatrix、Color 和首个子 primitive。
- primitive 的规范化标签、字段、别名、近似和 LOD 见[XML primitive](../schema/xml-primitives.md)。
- 球、圆台、偏心圆台、偏移矩形台与拉伸体使用 SDK Canonical 参数计算局部网格和范围。标准圆台的 TR 是顶半径，标准拉伸按单位方向乘 L。SDK 仅在调用方显式提供规则和来源依据时使用比例或完整位移的兼容解释。
- Boolean 在 L0/L1 采用轮廓近似（Union 组合、Difference/Intersection 保留第一操作数），L2 才执行精确 CSG。
- 远景/中景 L0/L1 跳过小于阈值的附属构件，只保留主体轮廓；全小构件 DEV 回退一个最大轮廓，不伪装成空设备。跳过只影响当前表示，不删除来源引用，也不写空几何结论。
- 标准菱形台、圆管扫掠、实体垫片及 L/I/C/T 型钢复用 SDK 的放样、扫掠和带孔轮廓算法。图示未定的接缝和型号估算单列精度。DEV 模板、空间目录和巡视资产的缓存键包含截面策略。见 [XML 图元](../schema/xml-primitives.md)。
- 未识别标签保留 `Unsupported/sourceType`，不能记作 empty。
- Wire/Cable 使用真实管径的样条管，另叠 1px 中心线保证低档位可见；中心线不参与拾取/测量。

## STL 与 GL

标准 MOD 叶子与 SDK 批次复用同一局部网格模板适配。Desktop 在原有材质合并、轮廓和 CSG 工作流中消费局部毫米缓冲。原始 STL 回退加载按引用取得中立实例，在同一工程几何批次的 STL 图层中，同一来源只解码一次并共享 Three 的 BufferGeometry。实例携带来源版本、根 occurrence、装配及叶引用路径；毫米到场景米的变换作用于实例矩阵。独占缓冲的 GLB 编译路径仍按原约定转换为米。参见 [SDK 中立几何出口](../../packages/gim-sdk/README.md#mod--stl-中立几何输出)。

STL 网格与范围查询均按声明的二进制面数消费记录，允许尾随字节。每面采用归一化的源法向，零法向由顶点绕序求得。解码时跳过零面积面，并汇总数量与首个面序号。网格和范围均取自剩余可绘制的三角面；整份 STL 只有零面积面时，浏览器将该叶记为空并继续装配同一 DEV 的其他来源。

旋转椭球沿 X 截切；瓷套按主体与两族裙边构造旋转剖面，L0 仅生成主体。绝缘子串记录每支端口、重复节距和片数。Wire 与 CurveCable 保留独立的源方向、管径与分段语义，未核证的剖面细节或插值约定以 `preview-only` 输出。GLB 诊断的 `previewShapes` 记录实际使用的预览或估算图元种类。组合或构造失败仍按可见根隔离。

SDK 的 `compileStl` 在源毫米坐标内解码 Binary/ASCII facet 并输出非索引网格。GLB 适配器直接采用独占位置、法向缓冲并在此处换算为米。独立范围查询复用相同语法，逐面更新极值，无需构造网格或回读已编译模板。

- STL 仅在标准二进制或 ASCII 布局可校验时给出范围；私有方言保留 unknown，不因范围未知被剔除。
- 同一 DEV 中重复引用的 STL 共享按规范化来源路径加载的顶点/法线缓冲，每个 occurrence 保留完整装配矩阵、引用路径和独立颜色。源法线为零时，共享模板使用解码阶段从可绘制面绕序算出的单位法线，各实例按自己的放置变换法线。奇异矩阵继续烘焙。它们仍组成一个 DEV GLB，不生成第二模板身份，也不删三角形来满足容量。
- 首次解析/编译及缓存加载均不额外建立 STL 源字节证明，不再生成源 STL SHA、额外扫描源包围盒，或为加载模板重走 DEV/PHM、重读 STL、逐三角反向比对。GLB 自身完整性、缓存源 SHA/会话绑定、有限坐标、有效索引和预算继续生效。500 m 不再作为拒绝合法模型的绝对尺寸上限；较大几何按既有 Float32 数值精度检查处理，不需要源真实性豁免。模板/放置不复制源证明标记。
- 同 UUID `.gl` 是可选辅助来源；不自动加入 SOLIDMODEL 主链。连接端点证据可读取 GL ConnectGuid，但 GL 不参与几何主链。
- 模板共享只检查静态结构、矩阵和显示所需 bounds；动画、skin/morph 或可变材质走独立实例路径。不为正常缓存再次遍历所有 position 元素审计有限值。GLTFLoader 已有的 bounds 直接复用，缺失时才计算。

## LOD 与调度

| 级别 | 触发 | 表示 |
|---|---|---|
| L0 | 视野外/首次基础表示 | 低分段 primitive、主体轮廓 |
| L1 | 可见且投影包围盒较大 | 中/高分段、伞裙/端子等细节 |
| L2 | 属性面板显式“查看精细模型” | 精确 CSG/精化，单对象请求 |

自动策略只返回 L0/L1：首次进入 L1 需投影包围盒较大边 ≥40 px；已 L1 时 ≥30 px 保持，低于 30 px 回 L0。选中、搜索或相机靠近只提高当前请求优先级，不自动进入 L2。相机停稳 200 ms 后重新评估；选择立即排队。

视域评估复用相机、视口、锚点和压力策略均未变化时的逐 occurrence 结果；范围、表示、状态、选择或精化变化会使对应结果失效。候选包围盒索引在固定视角下只核对变化项；视角变化时查询未改变的树条目，并精确扫描尚未纳入树的变化项，累计达到有界批量后再重建。旧条目按身份排除，移动到原分支之外的包围盒仍从变化集合检出。失效使用精确值比较，不通过容差改变可见性；模板入队和取消判断仍继续执行。

全站策略是最终为每个 occurrence 生成 L0，而不是只生成当前视野：视野内设备优先编译，视野外设备保留在请求集合中，按老化优先级在后台继续 L0。L1 只在有效视域内、投影包围盒足够大时按需生成，离开视域回 L0；L2 只由属性面板显式请求。远景 L0 与中景 L1 都使用轮廓表示并跳过小构件与小布尔开孔；L1 增加可见分段，L2 才执行精确 CSG。

自动 L1 在首个模型实际进入视口绘制流程后启用。每个 occurrence 先取得自己的 L0，随后可在其他 occurrence 继续加载基础表示时按视域请求 L1；当前视图缺少的基础表示仍优先于自动 L1。首个模型绘制后主动重新评估固定视角，避免细化等待全部基础表示结束或依赖相机变化才恢复。显式 L2 仍可进入优先队列。等待任务逐步提升优先级，用户可暂停自动 L1。

## Worker 与预算

- DEV Worker 池按逻辑核数约 60% 取 2–8 个；IFC 未结束前最多同时运行两个 DEV 编译，首个 IFC 完成后释放到池上限。
- 冷、暖路径的目录或模板缓存未命中时，都可按真实 DEV/PHM 引用准备仍未物化的来源，而不由“存在文件清单”推断数据已在内存。最多 64 个根独立推进，来源原生读取最多 2 批并发并跨根合并，同一路径只保留一份在途读取；DEV/PHM 引用解析按会话复用，完成的文件批次立即发布给 Worker，在 bounds/编译之间共享；单文件不超过 8 MiB、单批通常不超过 4 MiB（单大文件单独读取）、会话累计不超过 128 MiB。高内存压力暂停预读，Worker 已请求的必要小文件仍优先通过同一有界队列读取并共享，不逐 Worker 重复原生读取；超出准备预算的来源保留原惰性读取路径。整包路径 resolver 按源文件 Map 共享，已物化的共享依赖不重复读取。
- 大 DEV 先只做 DEV/PHM 发现并生成装配子树计划：按真实 `solid:`/`sub:` 边界分组，单个密集 PHM 退化为连续 MOD 任务批次，再平衡到最多 4 部分。各部分在池内并行编译，由一个 Worker 合并为单个 GLB；模板键、缓存键和 occurrence 放置不变，部分不形成第二模板身份。合并失败时回退一次整体编译。普通 DEV 保持模板级单任务；很小的模板由同一队列连续出队，不单独拆键。
- 重复 STL 的展开数据估计已超过 64 MiB 合并输入预算时，直接编译共享来源缓冲的整体表示，避免分区复制同源 accessor 后必然回退、取消仍在运行的子任务。最终 GLB 仍受 128 MiB 上限约束。
- 单个 MOD 来源超过 32 MiB 且无法按引用边拆分时，按可见根序号分成最多 4 个编译部分；每个部分仍保留原始 MOD 引用与 placement，合并后才发布一个模板。容量错误沿 `cause` 与 Worker 响应保留 `capacity-exceeded`，不能笼统记为解析失败。
- 模板任务用会话内 taskId 关联队列、Worker、反序列化和提交；诊断 ID 不进入持久化。
- 每个 Worker 的来源字节、解码文本、XML IR、DEV/PHM IR 缓存分别有界；模板 LRU 按实际顶点/索引缓冲区计量。
- 未消费 GLB 有结果数/字节预算；首视图基础表示提交以 0 ms 定时让出、单批 8 ms 软预算推进，其余提交以 8 ms 间隔、单批 6 ms 软预算推进，单任务不可中断。
- 进程树 private commit 预算为 7 GiB，80% 暂停预取和自动 L1，90% 回收未保护模板/空闲 Worker。浏览器 JS heap 的 80%/90% 保护独立保留，可见或选中表示受保护；RSS 不代替 private commit。此调度预算与本地性能验收的峰值增幅规则分别记录。

## 缓存与失效

已迁移图元的目录和巡视范围消费 SDK 的局部参数分析。Boolean 在组合局部坐标中逐边放置后求保守范围。实体分析的并、差、交分别取包围并、第一操作数和盒交集；显示初筛还包含低 LOD 或详细回退可能绘制的第一操作数。缺失引用、无效放置、循环和覆盖不全保留 unknown，已知部分的盒可供展示。视域剔除只使用完整保守范围。模板、目录和巡视派生缓存共用几何及显示范围策略指纹。

L0/L1/L2 的编译和持久化策略：

| 层级 | 编译 | 持久化 |
|---|---|---|
| L0 | 优先构建、优先显示全站最低成本表示 | 生成即持久化 |
| L1 | 进入有效视域后按需构建 | 热点才选择性持久化：选中/显式提升，或淘汰后再次请求 |
| L2 | 用户显式精化 | 默认不持久化，只保留会话内存模板 |

空、unsupported 和 source-invalid 终态只在 L0 持久化；L1/L2 不写这些标记，可由目录和源重新判定。

DEV 模板是共享资产，不是工程实体资产：很小的 DEV 由同一 Worker 队列合批调度，不拆模板键；大 DEV 按装配子树/MOD 任务拆分并行，重复模板共享同一缓存；最后按 occurrence placement 复用。模板拆分不能改变来源身份或实体成员。

| 缓存 | 键/内容 | 失效 |
|---|---|---|
| DEV 模板 | `DEV_GEOMETRY_VERSION` / 源 SHA / DEV 路径 / LOD | 几何版本、源、模板路径 |
| DEV 目录 | `DEV_SPATIAL_CATALOG_VERSION` / 几何版本 / 源 SHA / DEV 路径 | 目录/几何版本、源 |
| 浏览器 LOD | IndexedDB `gim-dev-lod-v1` | 源 SHA、DEV 路径、LOD |

模板/目录逐条原子提交，局部命中有效；不写“整工程完整几何”标记。manifest 损坏使几何域失效，不删除有效语义域；单 DEV 坏 GLB 局部回退原始几何。

## 状态与诊断

| 状态 | 含义 |
|---|---|
| `glb` | 可恢复几何 |
| `partial` | 有可渲染部分，同时有未覆盖来源 |
| `empty` | 源没有自有可渲染几何，允许零字节标记 |
| `unsupported` | 源存在但当前能力不支持，不能算 empty |
| `source-invalid` | 确定性源几何异常，零字节且保留诊断；不渲染 |
| 运行失败 | 读取/编译异常，不是可接受终态 |

常见原因码：`empty-device-xml`、`assembly-node-without-own-geometry`、`dev-no-solidmodel`、`phm-no-solidmodel`、`parser-unsupported`、`missing-dependency`、`source-invalid`、`capacity-exceeded`、`parse-failed`。缺引用携带原始引用证据；容量/预算与未分类解析失败不冒充源损坏。失败原因与 `failedVisibleRoots` 一并上报，不把 unsupported 并入 empty。

模板不设 500 m 绝对尺寸上限；空/非有限范围或超出范围时 Float32 坐标间距不足 1 mm 才拒绝。拒绝属于 `capacity-exceeded`/数值精度问题，不作为解析失败或源损坏证明；不再要求单 STL 源范围、源 SHA 或逐三角形证明。DEV 编译从依赖加载开始跟踪已创建的来源 Group，后续读取、放置、范围校验或导出失败均释放本次拥有的网格和材质；STL 共享资源按唯一对象释放，共享 MOD 缓存仍由其所有者管理。单 DEV 128 MiB、拆分输入 64 MiB 和原生单条缓存 128 MiB 上限不变。

产品时刻与统计：

- `devGeometryReady`/`baseRepresentationsSettled`：基础表示无失败收敛（含明确失败终态）。
- `devCurrentViewSettled`：当前视图所需档位完成；不等待全站。
- `devAllStationReady`：全部 occurrence 达到 L2 或合法空终态；不是普通浏览条件。
- 状态栏按 occurrence 统计已处理/显示/失败，模板任务数另计。

标准 XML 图元的标签注册表由 SDK 导出。Desktop 的旧 Cable（拐点语法）及 BeamChannel、LightBeamChannel、H 等提供方标签为宿主兼容接口。它们由项目词法进入旧表示，标准 CurveCable 与显式型钢走 SDK。模板缓存记录实际编译结果中的估算／预览状态，巡视目录通过同一 SDK 的分析取得保守范围与精度原因。范围查询保持无网格、无 CSG。

## 性能与边界

- 冷/暖、L0/L1/L2、模板编译/缓存命中分别计量；不能把“语义命中”写成“全站几何就绪”。
- 实例化批次默认关闭；只有固定路线 draw calls 下降 ≥30% 且帧耗时不回退才考虑默认。
- L0/L1 不做 CSG；L2 的 CSG/导出仍可能形成不可中断长尾。
- 真实样本的冷/暖结果以开发者本地 `tmp/gim-bench/` 私有报告为准，`output/` 默认保存匿名派生视图（非匿名 survey 例外）；测量方法见[Benchmark CLI](../performance/benchmark.md)，未达标项见[问题与限制](../open-issues.md)。

## 普通浏览路径的检查边界

正常模板命中不再重算整个 GLB 的 SHA-256；内容 SHA 沿用生成/写入时的身份，键中的源 SHA、DEV/LOD、长度与 GLB 解码仍有效。模板共享资格、包围盒、资源引用收集和冻结合并为一次节点遍历，后续构造/LRU 复用结果，不再重复扫顶点或整棵场景。

不做全包 128 MiB 来源预取；仅为实际目录/模板未命中的 DEV 物化其可达来源；先通知 Worker，再更新共享 Map，保证已有 Worker 收到真实 File。空间缓存的输入结构只验证一次，hydrate 复用该结果；轻量物理目录只检查来源/契约/长度、路径及矩阵，不做额外全体 SHA 重算。工程实体/来源缓存的必要结构与身份检查维持原边界，并已在首几何之后运行。

GLB 解码是把 Worker/磁盘字节转换为渲染对象的工作，仍须进行；它不等同于额外模型 Validator。索引、目录或实体识别不决定几何坐标与模板身份。性能收益留给开发者本地测量，未因删除检查自动批准基线。

暖开在首批模板调度前先消费目录缓存中的 bounds，避免把所有未知范围的根当作可见对象排队、读取后又取消。目录和模板均未命中的冷开仍可在首批目录查询返回后立即编译，不等待实体识别或 IFC。

首次 IFC 不可见或为空时，后续加载的 IFC 也加入首次可见绘制观察。空间语义、STD/SLD 与来源缓存有 all-IFC 完成后的独立启动路径，不以首个模型必须绘制为前提；整轮名称索引在 IFC 尾部完成时构建一次。已有坐标锚点的 DEV 在 IFC 尾部完成后可继续运行，首次可见/交互时刻仍只由真实模型绘制确认。

首次绘制观察器保留一次节点注册；`首次绘制观察注册` 记录本次新增观察节点数和注册毫秒数，重复根不重新遍历。该诊断复用已有 perf 记录，不作为模型校核，也不等待 GPU。

目录缓存按 64 个 DEV 批量查询，首批返回后即可消费、放置，后续批次读取与当前 bounds/模板处理重叠，不再等全部目录缓存预读结束。完整目录的完成标记仍等所有条目处理，未提前宣告齐备。本轮未调整任何结算指标或计时策略。

来源准备诊断复用现有 perf：每个根记录 queueWaitMs / prepareMs，每个原生读取批次记录 queueWaitMs / readMs、条目数和字节数。它们描述真实队列及 I/O，不改变自动加载、首帧或完全结算时刻；并发阶段时长不能相加当作墙钟耗时。

### 原始 MOD 浏览

节点的原始 MOD 检查入口按来源复用已解析文档。标准实体在 Geometry Core 中编译局部模板并按来源 occurrence 放置。Boolean、宿主兼容型钢、电缆中心线及带来源缺项的混合文档使用原装配器，以保留材质、导线、近似和局部失败诊断。DEV LOD 缓存继续按材质合批和可见根编译。

## 相关文档

- [几何资产与表示索引](geometry-assets.md)
- [表示与绑定](representations.md)
- [缓存域](caches.md)
- [XML primitive](../schema/xml-primitives.md)
- [几何模型](../schema/geometry-model.md)
- [IFC 运行时](ifc-runtime.md)

# DEV、PHM 与几何实例

物理主链通常为 CBM→DEV→PHM→MOD/STL，PHM 可以继续指向 PHM，DEV 可包含子 DEV。文件清单、几何可达性、模板和场景实例必须分别统计。
来源矩阵在 [SourceMatrixDecoder](../../packages/gim-sdk/src/parser/sourceMatrix.ts) 中统一到内部列主序。内部放置和缓存矩阵只用 [仿射校验](../../packages/gim-sdk/src/parser/affineMatrix.ts) 检查 16 项、有限值、仿射末行与线性基非退化性。显式无效值在受影响的局部回退单位阵并保留诊断。归一化列的行列式检查保留合法的小单位缩放与镜像。

## 目录

- [DEV 结构](#dev-结构)
- [PHM 结构](#phm-结构)
- [模板与 occurrence](#模板与-occurrence)
- [矩阵约定](#矩阵约定)
- [单位和轴转换](#单位和轴转换)
- [颜色](#颜色)
- [STL](#stl)
- [GL 辅助来源](#gl-辅助来源)
- [实现与验证边界](#实现与验证边界)
- [相关文档](#相关文档)

## DEV 结构

| 字段 | 含义/当前处理 |
|---|---|
| TYPE / DEVICETYPE | 设备类型原字段 |
| SYMBOLNAME 等 | 来源名称，不代替身份 |
| BASEFAMILY / BASEFAMILYPOINTER | FAM 来源，按实际引用解析 |
| SOLIDMODELS.NUM / SOLIDMODELn | 自有固体模板引用 |
| SUBDEVICES.NUM / SUBDEVICEn | 子 DEV 引用 |
| TRANSFORMMATRIXn | 对应块、对应索引的局部变换 |

DEV 是有序块文本。固体块和子设备块都可能出现 `TRANSFORMMATRIX0`，简单全文件 Map 会覆盖块内信息。当前 parser 先读标量，再按源顺序识别 solid/sub 块，保留稀疏下标，不把缺失引用后的矩阵移到前一个目标。
空目标/哨兵不生成有效引用，声明数量受资源上限约束。
合成结构：

```text
SOLIDMODELS.NUM=1
SOLIDMODEL0=assembly.phm
TRANSFORMMATRIX0=1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1
SUBDEVICES.NUM=1
SUBDEVICE0=child.dev
TRANSFORMMATRIX0=1,0,0,0,0,1,0,0,0,0,1,0,1000,0,0,1
```

两条矩阵分别属于 solid:0 和 sub:0。DEV 名称、PHM 名称和 MOD 名称不要求一致。

## PHM 结构

| 字段 | 含义 |
|---|---|
| SOLIDMODELS.NUM | 源清单声明数量 |
| SOLIDMODELn | MOD、STL、PHM 等目标 |
| SOLIDS.NUM / SOLIDSn | PHM 的另一组本体固体引用，可与 SOLIDMODELS 组并存 |
| TRANSFORMMATRIXn | 当前引用边的局部矩阵 |
| COLORn | 可选 R,G,B,A 覆盖 |

解析实际扩展名，不预设所有目标都是 MOD。递归时累积父矩阵与子矩阵，防环只针对当前分支，重复模板在不同路径的出现合法。
PHM 的 SOLIDS 与 SOLIDMODELS 组分别拥有索引矩阵和颜色。同一索引的字段可能重复，两组 NUM 也可先于全部引用出现；按实际引用行切换当前组，不能先压成单值键表再把后组矩阵用于前组。
没有自有 SOLIDMODEL 的节点仍可能有子设备或被其他路径装配，不能直接推定整个子树为空。
原始源的引用可达性与软件支持度分别记录：缺文件、循环截断、不支持图元、真正空内容和编译失败。

## 模板与 occurrence

模板键为规范化 DEV 路径，资源可共享；occurrence 键由源工程、物理 CBM 根及装配引用路径组成。
两次相同 DEV 的出现可以具有不同矩阵、颜色与语义归属。
不能用“去重 DEV 文件”删除 occurrence，也不能让 PARTINDEX 再生成一套几何。
身份 alias 只在所属根的物理子树查候选。候选不唯一保留 ambiguity，不能全局搜索并拿第一个同 UUID 对象替代。对应当前契约见 [语义模型](semantic-model.md)。

## 矩阵约定

GIM 来源允许两种输入排列。工程样本的平移在第 13、14、15 项。Q/GDW 11809—2023 附录 A.1.5 给出行序，A.3.7 表 A.6 的示例将平移放在第 4、8、12 项，读取该形式时对完整矩阵转置一次。
自动识别优先验证样本排列。明确的位移按通过校验的方向读取，未决的非对称矩阵等到同一 CBM 遍历或 DEV、PHM、MOD 文档结束后定向。文档无明确证据时继承工程来源约定。冲突或完全无证据时未决项优先使用工程样本排列。单位阵不参与判断。两种方向都不合法的值保留诊断。桌面每次打开按来源自动确定排列。IFC 自身和线路专用坐标不参与此转换。
IFC 放置按 `IfcProject.UnitsInContext` 引用的长度单位换算。读取 `IfcSIUnit` 时识别首位派生参数 `*`，同文件中的其他属性单位不能覆盖工程长度单位。
桌面对同一场地和同一楼栋的跨专业模型检查重复水平平移。仅在单楼栋、坐标轴一致、标高相同、唯一一方原点为零且另一方场地和楼栋平移相同的情况下比较墙体和柱位。两侧至少各有四个相应构件，校正后至少 95% 的柱中心落在墙体水平范围内，命中率提升至少 25 个百分点时，对该结构模型的显示、拾取范围和空间投影统一应用平移。原始 IFC、源放置和几何缓存保持不变。
内部 Matrix4 数组按列主序解释，点为列向量。`p_parent = M_edge × p_child`。

```text
array = [m00,m10,m20,m30, m01,m11,m21,m31,
         m02,m12,m22,m32, m03,m13,m23,m33]
translation = array[12], array[13], array[14]
```

累计顺序为 `M_parent × M_child`，不是调换顺序。
例如父变换沿 X 平移 10，子变换 X 缩放 2，局部点 X=1，结果 X=12。
完整链为 CBM、DEV/子 DEV、PHM 逐边累计，再乘 Entity 局部矩阵。
缺失或格式不合要求的矩阵按各 parser 的单位阵回退，并不能作为源矩阵本来正确的证据。
不能只提取平移；旋转、非等比缩放、镜像、剪切和非单位阵都影响结果。
不能用 `Object3D.applyMatrix4` 的分解/重组替代所有原始仿射语义。

## 单位和轴转换

当前 MOD/STL 加载将原始毫米顶点转为米。Entity 局部矩阵在原 MOD 空间应用，然后进行顶点单位转换。外部 placement 的平移分量乘 0.001，其旋转/缩放线性部分不重复乘 0.001。
等价表示：`p_project_m = S × M_assembly_mm × M_entity_mm × p_mm`，其中 `S=Scale(0.001)`；若顶点已转米，外部矩阵应使用 `S × M_assembly_mm × S^-1`。
项目 source→viewer 独立应用：GIM Z-up 先绕 X 轴 -90° 转为 Y-up，再乘 IFC baseCoordinationMatrix。当前组合为 `baseCoordinationMatrix × ZUpToYUp`。
首 IFC 决定锚点，因此冷/暖 IFC 顺序一致是坐标正确性的必要条件。
不能再次旋转已经处于 viewer 坐标的 IFC，也不能重复缩放缓存 GLB。
共享模板 placement 不修改共享 geometry；局部 raw fallback 的顶点烘焙有独立所有权。
源单位与轴转换的具体实现见[xmlModLoader](../../desktop/src/geometry-compiler/xmlModLoader.ts)、[坐标对齐](../../desktop/src/services/project/coordinateAlignmentService.ts)。

## 颜色

变电模型的显示设置提供「标准色」和「原色」，默认使用标准色，下次打开工程时生效。桌面和 Android 共用[附录 A 配色配置](../../packages/gim-primitives/src/geometry/stationPalette.json)。配置登记 Q/GDW 11810.1—2023 表 A.1 的 RGB 字节、透明度和来源标签。已识别的部件按对应条目着色。显式贴图、未知部件以及按项目或实际材质配色的条目沿用来源外观。相序或所属系统缺失、冲突时保留来源色。同一导体角色的独立相序、名称前后缀和括号限定参与同一次判定，例如 IFC 的 Name 为“A相母线”、ObjectType 为“B相母线”时保留来源色。双选色结构件未限定颜色时采用表列第一种颜色。此策略只作用于浏览表示，原始字段继续供查阅。
XML Color 与 PHM COLOR 使用四通道。RGB 为 0–255。
A 在当前样本中有百分制和字节制；当前渲染按文件内 max(A)>100 选择 /255，否则 /100。
A≤0 作为不透明哨兵，不能直接套用常规 alpha=0 透明含义。
PHM 颜色覆盖应作用于当前 occurrence 所有资源，不能修改共享模板材质影响别的实例。
缺少或非法 Color 使用当前缺省策略，不能宣称源颜色已恢复。
刻度规则是当前消费约定，不能仅凭导出厂商固定选择 A 的范围。

## STL

支持二进制与 ASCII 两类。二进制常见结构为 80 字节头、4 字节 little-endian 三角数，随后每三角 50 字节：normal、三个顶点和属性字节。长度校验为 `84 + 50 × N`。
ASCII 常以 `solid` 和 `facet/vertex` 记录组成；二进制头也可能含 solid，不能仅按开头文字判断。
PHM 可引用 MOD、STL 或混合。没有证据表明它们固定构成某种 LOD、互斥备用或固定设备类别。
二进制/ASCII 转换和单位逻辑见 [stlLoader](../../desktop/src/geometry-compiler/stlLoader.ts)。

## GL 辅助来源

同 UUID `.gl` 可与 DEV 形成 sidecar，包含 ConnectGuid、Direction、ConnectionRules、GimGeCableConcentration 等来源。存在辅助文件不代表它自动参与 SOLIDMODEL 主链。它的连接/空间字段与主几何事实分别保留，不能由相似 UUID 猜测主装配关系。
`GimGeCableSymbolicCurve` 中的标注线、标高线和 `GimGeCableConcentration` 中的接线点可以作为辅助信息保留。单独的标注或接线点不能证明存在具有确定路径和管径的三维电缆。

## 实现与验证边界

[devParser](../../desktop/src/gim/geometry/devParser.ts)、[phmParser](../../desktop/src/gim/geometry/phmParser.ts)、[sourceGraph](../../desktop/src/gim/geometry/substationSourceGraph.ts)负责原始结构与来源关系；XML 图元字段见 [XML primitive](xml-primitives.md)，运行时和缓存消费见 [DEV 几何](../architecture/dev-geometry.md)。
矩阵、alias 和嵌套数量只在 [台账](sample-corpus.md) 维护。
PHM 的 SOLIDS 与 SOLIDMODELS 使用各自的引用、颜色和矩阵槽。相同下标不跨组配对；冲突引用不选择任一候选。缺少矩阵仍表示默认单位变换；明确给出的空、冲突或无效矩阵记录来源行诊断，不把该降级结果标为完整来源。校验限于现有来源矩阵，不增加逐顶点审计。

### MOD Boolean 轮廓

`BooleanGraph` 按源 ID 解析有序操作数，隐藏声明仍可被可见根引用。低档 Union 合并两个操作数的轮廓，Difference、Intersection 采用第一个操作数。父子矩阵按引用边组合，跳过的切削体仍参与来源缺失和环的诊断。Desktop 依据放置后的毫米尺寸省略小件，并保留整组最大件兜底。
详细求值通过 `DetailedBooleanEvaluation` 组合叶网格与局部放置。后端收到同一局部空间下的一对有序操作数；Desktop 使用 `three-bvh-csg`，Node 可显式注入同一后端。图的成功结果与已证实的空可在该源及后端会话内复用。后端异常或引用缺失带来源诊断，可再次求值；显示端可继续展示有效轮廓。

## 相关文档

- [语义模型](semantic-model.md)
- [样本台账](sample-corpus.md)
- [变电 XML MOD](substation-mod.md)
- [DEV 几何运行时](../architecture/dev-geometry.md)
- [缓存域](../architecture/caches.md)

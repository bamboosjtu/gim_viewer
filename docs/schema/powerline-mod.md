# 线路文本 MOD 与 WIRE 来源

线路 MOD 由 [powerlineMod](../../packages/gim-sdk/src/parser/powerlineMod.ts) 独立提供五类记录入口。可通过 `parsePowerlineModResult` 获取状态和诊断。变电 Device XML 由独立入口处理。
分型与类型定义以 [lineModParser](../../packages/gim-primitives/src/geometry/lineModParser.ts) 和[IR](../../desktop/src/gim/geometry/ir.ts) 为准。

## 目录

- [内容分型](#内容分型)
- [HNum 逗号记录](#hnum-逗号记录)
- [POINT_LINE](#point_line)
- [Bolt 分节键值记录](#bolt-分节键值记录)
- [KEY_VALUE](#key_value)
- [WIRE、串与挂点](#wire串与挂点)
- [相关文档](#相关文档)

## 内容分型

| 优先级 | 类型 | 签名 |
|---|---|---|
| 1 | TEXT_POINT_LINE | 同时存在 CODE、POINTNUM、LINENUM |
| 2 | TEXT_HNUM_COMMA_RECORD | HNum 逗号记录 |
| 3 | TEXT_STRING_CONNECTION | G、原编号、x、y、z 五列接线点 |
| 4 | TEXT_SECTION_KV_RECORD | 独立 Bolt 节与键值记录 |
| 5 | TEXT_KEY_VALUE | ASCII 键名的 KEY=VALUE 行 |

处理 UTF-8 BOM、CRLF/LF 和空行。无法分类时不能默认当 HNum。
声明数和实际有效记录分别保留，数量上限不能被文件声明绕过。

## HNum 逗号记录

```text
HNum,1
H,27000,Body1,Leg1
Body1
HBody1,25000
P,1,0,0,0
P,2,1000,0,1000
R,1,2,L50,Q235,1,0,0,0,1,0
G,1,挂点A,100,0,900
HSubLeg1,0
HLeg1,1000,0
```

合成例仅表达记录形状。H 与 body/leg 标识按 parser 实际 token 保留，不能从 HNum 数字直接推定完整杆塔部件数。

| 记录 | 字段/结构 | 用途与边界 |
|---|---|---|
| HNum,n | 声明数量 | 有界计数 |
| H,height,body[,leg] | 高度、Body 与可选 Leg 引用 | 高度方案来源 |
| BodyN | 体段开始 | 刷新当前分块，保留顺序 |
| HBodyN,height | 体段参考高度 | 与点坐标独立 |
| P,id,x,y,z | 含 P 共 5 token | 局部节点 |
| R,id1,id2,spec,material,dir1x,dir1y,dir1z,dir2x,dir2y,dir2z | 含 R 共 11 token | angle 杆件 |
| R,id1,id2,spec,material | 含 R 共 5 token | tube 杆件 |
| R 的其他长度 | raw，合法端点可保留 | unknown，不猜测其余字段 |
| G,type,name,x,y,z | 含 G 共 6 token | 局部挂点，不是地理塔位 |
| HSubLegN,offset | 附腿偏移记录 | 依 body/leg 关系解释 |
| HLegN,commonHeight,nonCommonHeight | 接腿共用及非共用部分的高度（mm） | 分段归属按 Body、Leg、SubLeg 的出现顺序确定 |

骨架预览连接 P/R，不能宣称完整钢材实体或施工级模型。
`resolveTowerTopology` 为 Desktop 与 Android 提供同一组已解析 R 端点。全文件点号唯一时允许文件尾 R 跨 Body 引用；点号复用时在声明 R 的 Body 内解析，同一作用域重号的端点保留未解析状态。SDK 的 `compileTowerSkeleton` 消费结构化段，保留每根可用杆件的记录序号、G 挂点和孤立 P 的范围。二维预览使用 X/Z，三维骨架使用完整的毫米 XYZ。
在册 HNum 存在 P 分布于多个 Body、R 集中在文件尾部的布局，H 高度方案不截断几何。
当前预览在点号全文件唯一时按全文件 ID 连接杆件；出现重复点号时只在当前 Body 内解析，不借用其他 Body 的同号点或缺失端点。几何范围从实际连接的 P/R 计算，不按 H 或 HBody 裁切。
未匹配词法的行可能不进入结构记录，raw/source 应用于诊断；科学计数法等覆盖见未决事项。

## POINT_LINE

```text
CODE=201
POINTNUM=2
LINENUM=1
POINT1=1,0.001,0.002,10,13
POINT2=2,0.002,0.003,12,42
LINE1=1,2
```

表 B.73 的地理 POINT 按 id、纬度、经度、高程、节点代码存储。表 B.66 的四列点保留局部 x、y、z，须由排水沟或护坡引用确认角色。局部和坐标系待判的点不进地图。LINE 按原编号、行号、原文和有序点号保存。按相邻点号生成分段，重号、空槽、缺点只隔离相关边。开放线不闭合，各 LINE 和 MOD 独立。地图和检查器均保留孤立点。
表 B.9 五列 G 保留从 0 开始的编号，可与表 B.22 六列杆塔挂点分别读取。按引用路径累计放置矩阵，模板复用时分别投影。明确耐张串的奇数号为导线挂点，偶数号为跳线挂点。分裂线夹按奇偶分组，悬垂串不推定此角色。
索引 n 与 POINT.id 是不同字段，不能假定等同。
CODE 保留通道地物源码，POINT 的 type 保留节点源码。查看器用共享词典在点线 MOD 摘要及移动端跨越物详情展示 Q/GDW 11810.2—2023 表 D.1 的类型名称，含 PDF 第 54 页续表。未收录的码仍可查阅。跨越物的业务分类沿用自身 FAM 键族。
跨越 MOD 的点不是杆塔总清单；未引用点和非闭合线并不自动表示损坏。
当前正则对数字和 ID 具有具体词法限制，不保证任何合法数值写法都能消费。

## Bolt 分节键值记录

```text
Bolt
BoltNum=1
Bolt0=M20,100,8.8,1,2,0,0,3,4,5,0,0;1,100,200,300
```

表 B.46 的完整逗号记录按规格、露头长度、锚固长度和末尾三轴坐标提取，锚固型式及附加参数保留原始字段。三维只近似绘制杆体。短记录无法确定字段时报告诊断。
分节记录 `BoltN=` 的完整首段有 12 个逗号分隔的字段。第二项为露头长度，第十项为锚固长度，两者分别决定杆体高于基础顶面和伸入基础的部分。保留 `spec`、`length` 和原始 `restFields`。
分号后常见 code,x,y,z 四项位置。源文件可有多个分号段，不能固定宣布所有值只有两个段。
当前 parser 在第一个分号处分开，读取后续位置段前四 token，未消费的额外段不等于已经解析。
垫片、螺母和弯钩细节不在杆体预览范围内。

## KEY_VALUE

| 家族 | 字段/来源 | 当前识别 |
|---|---|---|
| 单桩 | type、H1..H4、d、D | 表 B.28，非适用偏心距允许缺省 |
| 承台桩 | H1..H6、d、D、e1/e2、b、B1、L1、cs、ZCOUNT、ZPOSTARRAY | 表 B.29，保留桩位三元组和数量诊断 |
| 岩石锚桩 | 直锚、承台、嵌固、斜锚，分别解析桩位、扩底和坡度 | 表 B.30–B.33 |
| 掏挖 | H1..H3、d、D、α1、α2 | 表 B.34 |
| 台阶、台阶底板 | H、b、N 或 Number、逐阶 H/B/L、适用时两轴坡度 | 表 B.35–B.36 |
| 斜坡底板、沉井、筏板 | 柱及底板、井壁厚度、梁高和柱距 | 表 B.37–B.39 |
| 直埋、钢套筒 | 管径、壁厚、可选固定盘或卡盘 | 表 B.40–B.41 |
| 装配式直柱与支架 | 固接、铰接、金属支架、混凝土构件支架，含 HX 分层和板条数 | 表 B.42–B.45 |
| WIRE | TYPE、SECTIONALAREA、OUTSIDEDIAMETER、WIREWEIGHT、COEFFICIENTOFELASTICITY、EXPANSIONCOEFFICIENTOFWIRE、RATEDSTRENGTH | 根据实际字段集合识别，不能只看 TYPE 大小写 |
| Unknown KV | 其他键值 | 原始集合与 key 顺序保留 |

基础同时接受 TYPE 和 type。区分大小写不同的 d / D 与 b / B。按表 B.28–B.45 识别 20 种形式，实际三维为浏览外轮廓。桩尖使用分段近似，支架使用截面包络，卡盘与接头未展开施工细节。参数键冲突、数量不符和不足会产生局部诊断。
单值集合采用后写值覆盖，不能代替文件原文本。未知字段不自动变成错误或强类型工程参数。
属性单位与设计用途需要对应字段来源，不能从英文键名推定所有文件使用同一单位。

## WIRE、串与挂点

WIRE 的源链为 CBM 语义/端点→DEV/FAM→PHM/MOD，结构与属性各保留来源。
POINTn.STRING/GPOINT/BLHA/MATRIX0 描述串、挂点、地理坐标和局部几何的关联。
挂点 ID 应在对应串/塔模板范围解析，不能全工程拿第一个同名 G 点。
BLHA 使用纬度、经度、高程、方位来源；地图投影交换为 `[lon,lat]`。
MATRIX0 是源字段，不自动与 BLHA 互相替代。跨塔导线、同塔跳线和缺端点各自处理。
CONDUCTOR、GROUNDWIRE、OPGW 和分裂来源保留，RawWire 数不等于物理档数。
KVALUE、导线材料与局部矩阵的完整工程含义尚未形成可验收公式。
当前地图曲线采用采样近似：有系数时按实现估算，缺省弧垂按档距比例并受上限约束。
它属于视觉示意，不能用于净空、张力或施工放样。
原属性长度、地理端点直线长度、采样曲线长度和回路里程必须分列。
当前地图行为见 [软件规格](../desktop/spec.md)，原 F2 长度见[台账](sample-corpus.md)；公式、词法与预览的未覆盖范围以本文件的能力边界说明为准。

### 已选装配

`selectTowerParts` 接受已确认的呼高和子腿编号，按源文件的 Body、Leg、SubLeg 顺序选择接身链与其接腿。尾部 R 块按已选端点归属，G 表保留模板及原声明作用域。节点坐标以最高呼高、最长接腿基础平面为基准；选用短腿时保留原坐标。分段来源不足时可继续浏览骨架。线路场景对同一接身及接腿下的子腿偏移单独匹配，MODLEG 按第三象限起顺时针独立选择四个减腿值（m 转 mm），从当前 Leg 下的 HSubLeg 唯一匹配。轴上归属不明或偏移重复时仅保留可确定的部分，并报告缺口。见 Q/GDW 11810.2—2023 附录 A.3、表 B.25 与条文说明。
`compileSelectedLineAssembly` 接收上述结构化输入、显式部件放置和尺寸。可识别的角钢与等径钢管使用局部截面模板，未解释的规格保留杆件线段。模型页可将同一已选装配置于不同塔位，Engineering 按 occurrence 和装配路径绑定。单桩支持表 B.28 的直段、扩底过渡及底缘；正值圆弧趾深而弧形未确定时上报缺项。承台、偏心柱和螺栓由给定中心与放置确定；公称螺栓外包络记录为预览。

### 导线端点与质量

POINT0/1.BLHA 给出最近塔位中心。POINTn.MATRIXi 给出相对塔位的第 i 根分裂导体端点放置，已包括串姿态。由调用方给出矩阵平移单位、依据与该矩阵父空间到工程空间的放置。塔模板 G 点另用模板放置，已在端点矩阵中体现的朝向只换算一次。可沿同一导线的 FAM 引用，用有单位的 BUNDLESPACING 复核子导体间距并记录来源。按塔位和串身份关联同名 G 点；只有塔侧挂点时保留预览质量。局部工程框架和椭球已指定时可换算东、北、天毫米坐标。保留源长度、端点弦长、离散路径长各自的含义。
`resolveWireLanes` 接收已解析的塔位与串来源。`compileLineSpan` 输出已知端口、中心线或按外径扫掠的导体。两端弦线记录为预览；缺少分裂布局时交付已定位的线与诊断。源折线路径附带三档截面离散误差。地图的屏幕采样和弧垂显示继续使用宿主策略。

## 相关文档

- [语义模型](semantic-model.md)
- [线路与移动端](../architecture/line-mobile.md)
- [几何模型](geometry-model.md)
- [样本台账](sample-corpus.md)
- [桌面软件规格](../desktop/spec.md)

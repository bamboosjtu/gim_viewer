# GIM 独立静态检查 CLI

[Skill 决策入口](../SKILL.md) · [项目验证规则](../../../../docs/validation.md) · [Schema](../../../../docs/schema/README.md)

## 运行

从仓库根目录使用 Python 3.11 或更高版本。目录、ZIP、探测、对照使用标准库。扫描 7z 载荷另需[固定版本的 py7zr](requirements.txt)，可复用已有解释器或在工作区内创建专用环境。以下为 PowerShell 示例。

```powershell
$skill = '.agents/skills/gim-sample-verification'
$cli = "$skill/scripts/verify.py"
$temp = Join-Path (Get-Location) 'tmp'
New-Item -ItemType Directory -Path $temp -Force | Out-Null
$env:TEMP = $env:TMP = $env:TMPDIR = $temp
python -B $cli probe demo/substations/substation03.gim

python -m venv tmp/gim-verification-venv
$py = (Resolve-Path 'tmp/gim-verification-venv/Scripts/python.exe').Path
& $py -m pip install -r "$skill/scripts/requirements.txt"
& $py -B $cli scan demo/substations/substation03.gim
& $py -B $cli scan tmp/my-unpacked-directory
& $py -B $cli batch benchmarks/l1/line01-06.json
```

按需要选用命令。直接执行 [verify.py](verify.py) 或在 Windows 使用 [verify.ps1](verify.ps1) 传递同样的参数。后者默认调用 `python`，可用 `$env:GIM_AUDIT_PYTHON = $py` 指定解释器。脚本不自动安装依赖。7z 解码缺失返回 `py7zr-required`。

| 命令 | 处理范围 |
| --- | --- |
| `probe FILE [--expect-sha256 HEX]` | 一次流式读取计算摘要，检查前 1 MiB 内的签名起点及完整签名字节。区分 7 字节 GIMPKGS / GIMPKGT、6 字节 GIMPKG 和偏移零的裸 7z / ZIP。选择最早的候选，解码在 scan 时验证 |
| `scan SOURCE [--expect-sha256 HEX]` | 单个原包、裸归档或独立解包目录。原包 SHA 对全部字节计算，目录 SHA 对按相对路径排序的路径、大小和逐文件 SHA 清单计算 |
| `batch REGISTRY` | JSON 含非空 samples 数组，每项有 path、sourceSha256。相对路径从注册表目录解析。保留输入顺序、重复输入和失败状态，逐项私有目录为 sample-0001 等 |
| `compare BEFORE AFTER` | 传入两份 snapshot.json 或其父目录，验证各自封存和明细，按来源和策略判定可比性，逐域核对记录数及摘要，并比较分类、计数和诊断 |
| `check SNAPSHOT EXPECTED` | 以独立维护的 JSON 对照指定字段。仅声明的断言具有证明力。详细差异键保存在私有目录 |

命令打印一行 JSON，包含状态、运行 ID、摘要和私有目录位置。可用 `--out output/自选新目录` 指定本轮独立输出，不能复用已有目录。默认生成 `output/sample-verification/<run>/summary.json`，仅含匿名统计、输入身份及摘要。原始路径和参数、`facts.jsonl` 与封存的 `snapshot.json` 在 `tmp/gim-sample-verification/<run>/`。请保留需要复核的快照及同目录明细。大包需要解码暂存空间和逐行明细空间，工作区 tmp 由开发者管理。

| 退出码 | 状态 | 判读 |
| --- | --- | --- |
| 0 | DETECTED、PASS、MATCH | 分别为已找到候选签名、完成所列静态检查且无已知缺口、对照一致 |
| 1 | ERROR、DIFFERENT | 输入、解码、环境或报告完整性失败，或同源对照存在差异。先核对状态再判断原因 |
| 2 | PARTIAL、MATCH_PARTIAL | 有局部缺口，或对照一致但仍有缺口。命令行参数错误也由 argparse 以 2 退出并打印用法 |
| 3 | INCOMPARABLE | 来源身份或策略不同，不能作为同源回归结论 |

## 正确性对照

先按匿名编号记录独立真值及其来源。下面是单个装配的结构示例，摘要应替换为独立核实的完整 SHA。不得仅从待测结果自动抄录期望值。对于 `directory` 使用清单 SHA。

```json
{
  "version": "gim-static-v1",
  "source": {"kind": "archive", "sha256": "<64 个十六进制字符>"},
  "project": "equipment",
  "status": "PASS",
  "gaps": {},
  "metrics": {"physicalRoots": 1, "uniqueDev": 1, "leafOccurrences": 2}
}
```

`version`、`source.kind`、`source.sha256`、`status` 和完整 `gaps` 必填，`project` 可选。至少给出一个 `metrics` 计数或 `domains` 项，后者使用 `{"rows": 2, "sha256": "..."}`。按需指定 `placement`、`issue` 等摘要，避免总数相同却改变了对象身份、矩阵或具体缺口。缺失指标不自动补零。对照示例命令如下。

```powershell
$before = (& $py -B $cli scan demo/lines/line01.gim | ConvertFrom-Json).private
$after = (& $py -B $cli scan demo/lines/line01.gim | ConvertFrom-Json).private
& $py -B $cli compare $before $after
& $py -B $cli check $after tmp/expected.json
```

封存摘要用于检测文件截断、内容漂移和误配，不提供发布者认证。原包与解包目录的身份类型不同。若要核实两者是否有相同文件，先对比 `inventorySha256`；该值包括所有普通文件及原始字节，额外的解包标记也会造成差异。

## 证据字段

逐行明细按 `domain` 区分。每个域按稳定扫描顺序对 UTF-8 JSON 行及换行符计算 SHA-256。路径、行号、ID、候选、矩阵、颜色和原始记录只留私有明细。

| 检查面 | 主要记录 | 判读限制 |
| --- | --- | --- |
| 容器与清单 | file、encoding | 文件名、扩展名、大小、SHA、前 4096 字节 NUL 粗判。文本严格 UTF-8，失败后尝试 GB18030 |
| 来源与 FAM | field、declaration、family、reference | 原始行、行号、声明与实际槽、节和多段值。变电标签和内部键、线路键及值分别保留。按引用所在目录、全路径、全局唯一文件名查找，保留歧义 |
| 可达与归属 | root、reachability、cbmOccurrence、semanticNode、partBinding | 反向来源、不可达文件、重复边、父装配身份。统计源节点而不推定工程整体真值 |
| DEV / PHM | placement、stlUpstream | 实例保留来源槽位、父子路径、逐边矩阵及 PHM 颜色。列主序，父矩阵乘子矩阵。显式无效矩阵记诊断后按单位阵降级。PHM 非单位统计逐项绝对差大于 1e-8 |
| MOD / GL | xml、entity、attributeRange、stretch | 统计原标签和参数、重复 ID、可见性、Boolean 依赖、贴图、颜色、截面与位移。未知标签单列。合法空与解析失败分开 |
| 范围与 STL | stl、placement.knownPartBounds | 优先用长度核对二进制三角数，ASCII 查完整记录。按源单位计算 STL 顶点和可识别球体、长方体、圆柱、拉伸体的保守范围。只含已核对部分，不是全部可绘几何的精确范围 |
| IFC | ifcIdentity、ifcBinding、ifcProperty、ifcRelation | 只从[列明的对象类型](gimcheck/ifc.py)首参数中读取 22 字符 GlobalId，保留 Express ID、显式空间包含、聚合及 Pset。只对可读交换结构、唯一文件及唯一对象发布关联。集合外的对象、复杂 STEP、属性继承、空间坐标和渲染需专项复核 |
| 线路 | towerRecord、hnum、corridor、corridorPoint、bolts、lineParameters、lineObject、wireGroup、crossing | HNum 端点、原始 CODE 与 POINT 类型、Bolt 分段、参数签名。统计显式串归属能证实的不同塔对，同塔另列。FAM 键族只给候选，未重建工程曲线或物理档真值 |
| 逻辑与问题 | logical、issue | 实际 XML 根、gridId、局部异常和未支持范围。只读 SVG，不执行图纸 |

## 资源与复核

检查归档路径、重复项、链接、数量、声明长度、压缩比和解码字节数。归档上限 2 GiB、单条 1 GiB、合计 8 GiB、20 万条、压缩比 1000。7z 和 ZIP 只写工作区内单个临时数据文件，不按成员名解包到磁盘。非 IFC 文本超过 64 MiB 记缺口。STEP 单语句上限 8 MiB，图遍历限制 512 层和 50 万次访问，明细超过 300 万条停止出具快照。未覆盖对象和未知输入不能视作已验证。

```powershell
python -B -m unittest discover -s "$skill/tests/unit" -v
& $py -B -m unittest discover -s "$skill/tests/local" -v
```

单元测试仅覆盖纯值和协议。本地测试自建独立目录，覆盖归档、解包目录、引用和回归命令。缺解释器、依赖或本地样本须单列，禁止将工程样本或性能矩阵放入远程 CI。

如需对照自备 L1 原包与[样本台账](../../../../docs/schema/sample-corpus.md)，使用 `& $py -B "$skill/tests/local/registered.py" line01 substation01 substation03`。参数可选台账内任意一组线路和变电 ID。它单独核对身份、归档清单、线路层级或 PHM 矩阵与递归计数，逐包打印缺口。退出 0 只表示所选台账字段相符，保留各次扫描的 PASS / PARTIAL。需要实际输入时按登记文件选择路径。

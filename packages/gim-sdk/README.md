# GIM SDK

GIM SDK 是仓库内的核心能力包，供桌面 Viewer 处理格式解析、来源、语义、物理目录、实体绑定和模型树投影。SDK 与应用各自维护版本，域契约使用 v1。

| 出口 | 能力 |
|---|---|
| `@gim/gim-sdk/parser` | CBM/FAM/DEV/PHM/MOD/FileDevRelation/IFC STEP/SCH/STD/SLD 语法、原始值和诊断；不依赖五个 Core |
| `@gim/gim-sdk/source` | 共享文档、来源图、引用实例、来源收集 |
| `@gim/gim-sdk/semantic` | 中立证据的类别、整体身份和唯一主归属 |
| `@gim/gim-sdk/geometry` | 独立物理 occurrence 目录、矩阵、表示地址索引、局部 MeshData 编译，以及独立于网格的图元和文档范围查询 |
| `@gim/gim-sdk/engineering` | 工程整体与一对多表示绑定、歧义解析 |
| `@gim/gim-sdk/projection` | 清册 / 工程组成 / 来源投影和成员树查询 |
| `@gim/gim-sdk/source-adapter` | 来源证据到纯语义归一化的适配 |

根出口提供这些能力的命名空间，桌面与外部消费者通过根入口和七个能力子路径消费 SDK。

## 构建与检查

在本目录执行 `npm ci` 和 `npm run build`。默认 import 使用构建后的 ESM，桌面和测试通过 `gim-source` 使用当前源码。构建把 `gim-primitives` 和三角剖分依赖内联为 ESM，随包交付闭合的 `.d.ts` 类型图。内部开发使用 `gim-source`；外部 NodeNext 与 bundler 消费默认读取 `dist`。构建清单记录 Node、npm、TypeScript 版本；CI 在 Node 22/npm 10 和 Node 24/npm 11 运行真实 tarball 消费检查，覆盖率以 Node 22 的 V8 计量。目录与识别策略按[实体目录](../../docs/engineering/catalogs/README.md)维护及同步。

`npm test` 执行包内单元测试。`npm run test:consumer` 使用工作区 `tmp/` 中的隔离 Node 消费项目验证构建产物。

```js
import {parser, source, sourceAdapter, geometry, projection} from '@gim/gim-sdk';

// reader supplies actual entry paths and a bounded, deduplicated readText callback.
const graph = await source.extractEngineeringSourceGraph(reader);
const physical = geometry.collectSourceGeometryOccurrences(graph);
const locations = geometry.sourceGeometryLocations(physical);
const inputs = source.collectEngineeringSources(graph, ifcObjects, ifcModels, ifcNodes, locations);
const snapshot = sourceAdapter.normalizeEngineeringSources(scope, inputs);
const views = projection.projectEngineeringNavigation(inputs, snapshot);
```

宿主负责容器/XML 文本读取、Worker、缓存、会话、渲染和界面。Node 消费者将 XML 文本转换为保留属性字符串的 `XmlModNode`，再经公开出口编译局部毫米网格。

```js
const raw = parser.parseXmlModRoot(rootNode, {
  sourcePath: 'MOD/unit.mod',
  matrixLayout: 'project-column-major', // A.3.21 示例使用 'a3-21-example'
});
const result = geometry.compileXmlModDocument(raw, { lod: 2 });
const range = geometry.queryXmlModBounds(raw, { purpose: 'analytical' });
for (const entity of result.entities) {
  if (entity.templateKey) {
    const mesh = result.templates.get(entity.templateKey).mesh;
    // mesh.positions / normals / indices 为共享局部缓冲，放置见 entity.source.transformMatrix。
  }
}
```

Desktop 的 DOM 与 Worker 入口均选择工程列主序布局并读取同一 Raw 文档语法。29 类标准图元使用 SDK 局部模板，宿主按需套用材质、装配和 LOD，混合 MOD 的 Boolean 与其余叶子继续使用宿主求值器。IFC 解析结果作为对象证据传入。物理目录和来源实例可先于语义识别交付，组成投影引用已建立的实体。

**兼容接口。** `@gim/gim-primitives/geometry/ir.js` 的 `XmlModGeometrySource.entities` 与 `@gim/gim-sdk/parser` 的三参数 `parseXmlModRoot(root, path, mapper)` 保留旧 DTO 调用契约。标准图元的新功能只在 Raw／Canonical 接口维护。Desktop 的旧类型消费限于 Boolean、Cable、提供方型钢和 Unsupported；其余 29 类的旧标签映射和重复网格构造已移除。独立 Blender 工具维护自身的快照。

各图元的参数、预览约定和实际样本覆盖见[逐项能力与证据](../../docs/schema/xml-primitives.md#逐项能力与证据)。包内测试与夹具随源码维护。可从 `desktop/` 运行 `npm run test:module -- ../packages/gim-sdk/src/semantic`，同时检查 SDK 模块和 Viewer 消费者。实体盘点器使用独立 Python 实现，通过配置与共享契约用例核对结果。

语义快照的 `diagnostics` 可用 `sourceId` 定位实例。`path` 和从 1 开始的 `line` 指向该实例的声明，例如 CBM 的 `OBJECTMODELPOINTER` 或父 DEV 的 `SUBDEVICE` 行。同一文件中的重复引用各自保留位置。IFC 只有文件及对象地址时省略行号；跨多个对象形成的冲突保留组标识。

## MOD / STL 中立几何输出

`@gim/gim-sdk/geometry` 的 `compileGeometrySource` 接收已解析的 Raw XML MOD 或 STL 字节。输入的 `sourceVersion` 标识数据版本，例如工程源 SHA。Node 宿主可以使用 [XML 文本读取示例](node-xml-mod-consumer.mjs) 提供 Raw 文档。原有单图元、文档及 STL 编译入口继续可用。

```ts
const input = { format: 'xml-mod' as const, sourceVersion, document: raw }
const source = geometry.compileGeometrySource(input, { lod: 2 })
const batch = geometry.placeGeometrySource(source, [
  { rootOccurrence: 'CBM/A', assemblyPath: 'solid:0', localToParent: matrixA },
  { rootOccurrence: 'CBM/B', assemblyPath: 'solid:0', localToParent: matrixB },
])
const range = geometry.queryGeometryRange(input, { purpose: 'analytical' })
```

STL 输入使用 `{ format: 'stl', sourceVersion, sourcePath, bytes }`。模板包含只读使用的局部毫米网格；实例携带独立地址、ID 和列主序的外部放置乘声明矩阵。对象的范围及具名端口在对象局部空间，单独查询的范围在来源文档空间。声明的可见性、诊断和可用性与部件质量分列。STL 的网格独立于 LOD，退化面继续按浏览规则跳过。G0 输出 MOD 叶子的网格；尚无中立网格的 Boolean 根保留声明与诊断，Desktop 的组合仍沿用生产求值路径。

使用 `port.postMessage(batch, geometry.geometryTransferList(batch, 'retain'))` 可保留发送端模板，普通 ArrayBuffer 由消息通道复制。所有调用方都已放弃发送端缓冲时使用 `'move'`，每个底层 ArrayBuffer 仅出现在转移列表中一次。移交会分离发送端该来源及其他批次引用的同一缓冲。独立消费者用例见 [Node 与 Worker 验收](neutral-geometry-consumer.mjs)。

八个入口的符号、稳定性、使用前提、所有权与消费者见 [API 清单](API.md)。

## 输入与发布契约

物理目录与来源图按分支记录深度限额，达到总 occurrence 预算时停止接纳，`truncated: true` 标记物理目录已返回的部分，来源图的限额诊断使工程来源 `complete` 为 `false`。来源读取取消会终止请求。默认 eager FAM 和显式延迟物化均保留可读取的兄弟，失败项按文件路径进入诊断。宿主可复用同一文档读取器。

STL 按输入面计量，每面三个顶点（含退化面），同时遵守固定五百万面上限及调用方的 `maxVertices`。IFC provider 交付调用期间不可变的六值顶点与三角索引缓冲；SDK 在首次消费索引视图时核实最大索引，局部失败只剔除对应 part。Boolean 求值使用显式栈，达到本根的遍历或展开预算时给出根诊断。

`templateKey` 用来查当前编译结果或其派生批次的 `templates`。跨请求可按模板对象身份缓存。不同预算可能生成不同网格，因此跨批次缓存不得只用键字符串。导航缓存自动跟随目录排序、标签与系统用途的内容指纹，几何仍由自身域控制；开发库结构变更时按[缓存域](../../docs/architecture/caches.md)重建。

SLD 的 `safeSvgOuterHTML` 面向静态 SVG 图像。宿主用 `img.src = URL.createObjectURL(new Blob([svg], {type: "image/svg+xml"}))` 展示，在加载、失败或销毁后释放 URL。宿主负责隔离来源样式，勿把字符串赋给页面的 `innerHTML`。

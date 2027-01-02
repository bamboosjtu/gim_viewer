# GIM浏览器 Android 应用

面向本地线路、变电和独立设备 GIM 的 Android 浏览器。当前能力、边界和验收见[移动端规格](../docs/app/spec.md)，界面与响应式布局见[移动端 UI 规范](../docs/app/ui.md)。

## 开发与构建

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
cd ../../app
npm ci
npm run dev
npm run build
npm test
python scripts/prepare-samples.py
npm run test:sample
```

样本准备、前端验收与原生导入验收优先读取 L1 登记的 `demo/lines/line01.gim` 至 `line06.gim`。缺少某一包时从 `demo/` 查找同名文件。预览夹具输出到 `output/mobile-samples/`，需要 Python `py7zr`。不覆盖 `demo/`，六包测试缺少输入会失败，不自动跳过。
浏览器开发模式有本机样本入口，使用 IndexedDB 模拟缓存；正式 Android 构建没有样本入口。
浏览器预览不能验证 SAF、Android 私有 SQLite 或定位权限。
Android 环境需要 JDK 17、Android SDK 36、NDK 28 或以上、Rust Android target。
提交的 Android 工程固定 minSdk 29 / targetSdk 36，AGP 8.13、Gradle 8.14.3、Kotlin 2.2.20。

```powershell
# 在 app/ 下；按本机路径设置环境变量
$env:JAVA_HOME='C:/Program Files/Java/jdk-17'
$env:ANDROID_HOME='D:/ProgramData/Android/Sdk'
$env:NDK_HOME='D:/ProgramData/Android/Sdk/ndk/28.2.13676358'
rustup target add aarch64-linux-android x86_64-linux-android
./scripts/android.ps1 -Task build -Debug
# 或：npm run tauri -- android build --target aarch64 --apk --debug
```

已有 `src-tauri/gen/android/` 工程可直接构建。重新生成时应保留 SDK 与 Gradle 版本、备份禁用和数据提取规则等配置。调试 APK 用于安装验证，正式发布要求见[Android 发布包验收](../docs/validation.md#android-发布包验收)。
Release 开启 R8，并加载 Android 默认优化规则及项目的 Jackson 枚举反射保留规则；
不能仅凭 Debug 启动成功认定 Release 可用。发布 APK 需用正式 keystore 签名。
本地内部测试包使用 Android 调试证书签署优化 Release，供安装验收，不作为正式发布签名。

## 变电与独立设备几何验证（M0）

M0 在 Android WebView 中读取真实来源条目，验证 DEV 和 IFC 的绘制、拾取与释放。用上节的开发命令先构建共享 GIM SDK，安装 `app/` 依赖并设置 JDK、Android SDK/NDK 与目标 ABI。准备本地输入需要 Python 3.11 或以上及 `py7zr`。以下命令在 `app/` 下运行，示例使用开发者持有的 110-B1-2 整站与 1T-S-D1-F-K-1a 独立设备包。

```powershell
$probeTmp = (New-Item -ItemType Directory -Force ../tmp/android-m0).FullName
$env:TEMP = $env:TMP = $env:TMPDIR = $probeTmp
$stationGim = '../demo/变电站通用设计模型/110-B1-2 三维设计.gim'
$deviceGim = '../demo/通用模型/2025/1.主变压器/1T-S-D1-F-K-1a.gim'
python scripts/prepare-dev-probe.py $stationGim "$probeTmp/station.devprobe" --cbm 'CBM/db875729-d49a-4aec-b41a-346a2f5737d5.cbm'
python scripts/prepare-dev-probe.py $stationGim "$probeTmp/station-stl.devprobe" --cbm 'CBM/0467dc23-c384-49d2-87e7-6f2337f4a492.cbm'
python scripts/prepare-dev-probe.py $deviceGim "$probeTmp/equipment.devprobe"
python scripts/prepare-ifc-probe.py $stationGim 'CBM/预制辅助用房.ifc' "$probeTmp/station.ifc"
npm run tauri -- android build --config src-tauri/tauri.probe.conf.json --target aarch64 --apk --debug
```

验证配置会执行 `build:probe`，将开发页、Worker 和单线程 web-ifc WASM 一起打进 Debug APK。x86_64 模拟器将 `--target` 换成 `x86_64`。安装并启动此次构建的 APK，在 Chrome 的 `chrome://inspect/#devices` 中检查包名为 `com.gimviewer.powerline.geometryprobe` 的 WebView，在其控制台执行 `location.assign(new URL('./geometry-probe.html', location.href).href)`。页面标题为“Android 几何验证”。普通构建继续通过 `index.html` 启动线路工作区。[验证配置](src-tauri/tauri.probe.conf.json) · [前端入口配置](vite.config.ts)
把准备好的 `.devprobe` 和 `.ifc` 放在测试设备可选择的位置，并保留本机 `.source.json` 与原包 SHA。进入开发页后，断网逐项点击“载入来源”。

| 输入和模式 | 在 Android 上实际执行的工作 |
| --- | --- |
| 整站或独立设备的 `.devprobe` | 跟随指定 CBM 的真实 DEV/PHM 装配与逐边矩阵，在 Worker 中编译可达 MOD/STL 并放置实例。输入载体保存原始来源字节、根 CBM 和源包 SHA。结果覆盖所选设备根。 |
| 原始 IFC 条目，选“Fragments 整源” | 单一转换 Worker 用随包 web-ifc 转换当前 IFC，交接后终止。随后 Fragments 3.4.6 用 classic Worker 加载和绘制模型，内部线程池上限取该版本的最小值 2。拾取返回来源和 Express ID。 |
| 同一 IFC 条目，选“web-ifc 单对象” | 重新选择同一文件，直接提取首个有三角面的真实构件，关闭源模型后绘制和拾取该对象。该模式单独记录。 |

每次实测在工作区 `output/log/` 记录构建及 APK SHA、设备型号、物理真机或模拟器、Android/WebView 版本、源包 SHA、选用的 CBM／IFC 条目及 IFC 字节 SHA。保存视口截图与页面报告。对 DEV 核对 `parts`、`templates`、`diagnostics` 及拾取的 `sourceId/address`；对 IFC 核对模式、`fragmentBytes` 或单对象 `expressId`，以及实际点击得到的 `picked.expressId`。两条链都要看到真实模型、`status: drawn`、正数 `triangles`，并记录 `drawCalls` 和 `firstDrawMs`。点击“释放”后保存 `status: released`、`resources.before/after` 和 `contextLost`，再重开同一来源核对。Three 的资源计数用于观察本次视口释放；进程内存及跨次保留量另行测量。原始 GIM 的手机端导入、内容路由及整站完整覆盖分别按后续阶段验证。

### 真机 GPU 上传取证

用 `VITE_GIM_GPU_DIAGNOSTICS=1` 构建可调试的真机测试包，在 WebView DevTools 中执行[上传计数脚本](tests/local/gpuUploadTrace.js)，再打开工程。读取 `window.gimGpuUploads` 可查看 DEV、IFC 各显示层级的缓冲与批绘制纹理上传次数、传入数组字节数和上一帧绘制计数。未识别的数组单列为 `unassigned`。字节数描述 JS 传入的视图长度，GPU 驱动分配失败及发生线程需结合相同 PID 的设备日志确认。页面重载结束本次采集。

## 密钥与存储

Android 安装包不读取或内嵌 `.env` 密钥。首次安装的天地图密钥为空，用户在“地图设置”中手动配置，保存在应用私有目录；未配置时使用 OSM，在线底图失败仍可查看工程图。
浏览器预览同样默认使用 OpenStreetMap。天地图密钥由用户在设置中填写，预览设置仅保存在本机浏览器中。
旧格式设置中的密钥在升级时清除一次，避免沿用旧包自动写入的开发配置；新版手动配置正常保留。
地图请求向所选底图服务发送用户配置的密钥和瓦片范围。
工程保存于 Android 应用 filesDir 下 `projects/<sha256>/`：源 GIM、SQLite 文本来源与语义/预览缓存、metadata。SAF 流式复制和校验，原生解压受配额约束，Worker 建立对象与索引。
删除工程会删除整个私有工程目录。定位仅在用户主动点击且授权后读取，不持久化位置。

## 共享模块

- `packages/powerline-viewer` 为双端按需加载的三维场景，复用移动 ViewerHost。地图启动时仅加载模式切换入口。
- `packages/powerline-core`：桌面/移动共用的 CBM/FAM/DEV、线路 MOD、graph 与路径解析；移动领域投影、距离和 HNum 预览也在纯模块中。
- `crates/gim-native-core`：两个平台共用的有界容器解压，移动路径输入无需经 JS 读取整包。
- `crates/tauri-plugin-gim-import`：Android SAF、ContentResolver 流式复制、SHA、取消与进度，以及 Android 系统前台定位、WindowInsets 和地图沉浸窗口控制。
- `packages/plugin-api`：Host API v1 的清单、工程上下文、数据集生命周期和只读查询契约；`app/src/native/pluginPanel.ts` 装配移动端宿主，`desktop/src/services/plugins/pluginPanel.ts` 装配桌面端宿主。签名 `.zip` 由两端原生宿主验签，业务运行时分别隔离在 Node Mobile 服务和桌面 Node 子进程。

线路入口使用 Canvas 和按需加载的地图。变电和独立设备通过各自的工程工作区按需加载 Three.js。混合站逐源加载随包 Fragments 和 web-ifc WASM。线路工程覆盖层先用 Canvas 显示，底图按设置加载，天地图失败回退 OSM，再回退 Canvas。生产解析 Worker 为普通 IIFE，兼容 Android 10 的 WebView 74；旧 WebView 使用有界二维瓦片渲染，支持相同的天地图、OSM 和工程交互，新版 WebView 使用 MapLibre。瓦片缓存只在内存中，最多保留 192 项。

### 工程树与详情

工程树和详情面板均可通过底部导航独立打开/收起，所有屏宽均提供关闭按钮。
“地图”收起两者；选择对象打开详情，窄屏下同时关闭覆盖地图的工程树。
新工程默认收起面板，用户选择按工程保存，折叠/展开和旋转不重置；收起后地图占据释放的区域。

### 安全区与沉浸地图

普通界面采用 edge-to-edge：WebView 铺满窗口，原生只发布安全区 CSS 像素，Header、底部导航和浮动控件避让系统栏/刘海。Header 内容区为 52 CSS px，蓝色背景延伸至状态栏。
地图工具栏分别提供“显示完整工程”和“进入/退出沉浸地图”。沉浸地图覆盖整个窗口，隐藏树、详情、底部导航及系统栏；边缘滑动临时唤回系统栏。返回键、设置、我的工程或离开前台恢复普通界面；面板偏好与地图视角保留，全屏状态不持久化。
前台恢复、窗口尺寸变化和模式切换完成后刷新原生安全区；较新的 Insets 事件优先于过期查询。
旧 WebView 的控件安全间距在 JS 中计算，窗口高度保留 `100vh` 回退。
Android 当前最小屏宽小于 600dp 时固定竖屏；折叠展开或进入平板尺寸后解除方向限制，保留其他布局。

### 选中对象与工程元信息

沉浸地图中选择对象，在左下方显示可关闭的概览浮层，与详情页共用指标来源；右侧工具可操作。
概览采用紧凑标签/值布局：窄屏（<600 CSS px）单列，每行左侧标签、右侧数值；较宽窗口双列，长关系占整行。关闭和查看详情保留 44 CSS px 点击区域。
“查看详情”退出沉浸并打开当前对象概览；浮层不挤占地图，也不加载隐藏详情的塔形预览。
选择工程根节点时，概览、属性和来源页展示私有源 GIM 的头部元信息：工程名称、设计单位、原始单位、导出软件/时间和标准标识，并保留字节偏移及编码。只有匹配在册分段布局的头部才赋予字段角色；未知布局展示未命名原值，空字段不补造，未确认单位不标为软件厂商或业主。
头部独立按需读取并校验源身份，不改写语义缓存版本或重新导入既有工程。
跨越物按自身 FAM 键族细分为电力线、房屋、树木、公路、铁路、河流和地下通信电缆，类型筛选、普通概览和沉浸浮层共用分类；空键值仍保留证据，原始业务码独立显示。未知/冲突不会强行套用类型。旧语义缓存打开时从已有源包自动重建，无需重新导入，当前契约见[缓存域](../docs/architecture/caches.md)。

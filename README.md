# GIM Viewer

GIM Viewer 支持在 Windows 和 Android 上离线浏览变电站、输电线路和独立设备模型。打开变电站后，可以从工程树或清册选择设备，在三维视图中查看对应部件和数据来源。打开线路后，可以从地图选塔，查看整塔、邻档和纵断面。Windows 还支持第一人称巡视和离线工程校验。
[下载 Windows 0.3.0 预览版](https://github.com/bamboosjtu/gim_viewer/releases/tag/desktop-v0.3.0-preview) · [下载 Android 0.3.0 预览版](https://github.com/bamboosjtu/gim_viewer/releases/tag/android-v0.3.0-preview) · [全部发布](https://github.com/bamboosjtu/gim_viewer/releases)

## 变电工程

### 三维浏览

从工程树或设备清册中选择设备，三维视图会同步定位。打开详情可以查阅设备属性、所属间隔和模型来源。图中为 110 kV 户外变电站通用设计 110-B1-2 方案。

| Windows | Android |
| --- | --- |
| <img src="docs/screenshots/desktop-substation.png" width="820" alt="变电站三维全景，清册中选中的油浸式变压器同步高亮"> | <img src="docs/screenshots/android-substation.png" width="214" alt="安卓端变电站三维全景及工程树和详情入口"> |

### 巡视模式

从大门或选定位置进入站区，按 WASD 沿道路行走，经过门洞和楼梯。将准星对准设备，按 F 查看属性。[巡视操作](docs/desktop/ui.md#第一人称巡视)

![Windows 变电站第一人称巡视，沿站内道路查看两侧设备](docs/screenshots/desktop-patrol.png)

## 输电线路

### 二维地图

打开线路时默认显示二维地图。选择杆塔、物理档或跨越对象，工程树、地图和详情会同步定位。Android 还支持现场定位。
首次使用默认加载 [OpenStreetMap](https://www.openstreetmap.org/copyright)，无需密钥。天地图影像、矢量和地形底图需要在本机设置中填写密钥。使用在线底图时，地图服务商会收到当前视野对应的瓦片请求。Windows 在 OSM 加载失败时还会尝试 CARTO 备用底图。要离线浏览或避免发送区域信息，请选择「无底图工程图」。下图使用虚构线路展示无底图模式。

| Windows | Android |
| --- | --- |
| <img src="docs/screenshots/desktop-powerline.png" width="820" alt="Windows 线路工程图，按耐张段展开 12 个塔位和 11 档导线"> | <img src="docs/screenshots/android-powerline.png" width="214" alt="安卓端二维线路工程图，显示塔位和档线"> |

### 三维模型

切换到「三维模型」，从底栏「定位」选择全段、整塔、塔基、挂点或邻档。「显示」可以切换地面和单塔视图。整塔默认从选塔中心地面以上 1.65 米处仰视，转到地下可以查看基础和地脚螺栓。
点「纵断面」打开悬浮图，拖动标题可调整位置，点选塔位可联动三维视图。图中塔号已经匿名化。地面与导线弧垂仅供浏览。在线地形需要单独确认，详见[线路三维与移动端边界](docs/architecture/line-mobile.md)。

| Windows | Android |
| --- | --- |
| <img src="docs/screenshots/desktop-powerline-3d.png" width="820" alt="Windows 线路三维模型与下方纵断面面板，橙线标出选中塔位"> | <img src="docs/screenshots/android-powerline-3d.png" width="214" alt="安卓端线路三维视图与纵断面面板"> |

## 独立设备

打开单台设备的 GIM 包，从装配树逐层选择部件，查看三维位置、属性和引用来源。

| Windows | Android |
| --- | --- |
| <img src="docs/screenshots/desktop-device.png" width="820" alt="Windows 变压器装配视图，选中油枕并显示属性"> | <img src="docs/screenshots/android-device.png" width="214" alt="安卓端变压器三维模型与部件浏览入口"> |

## 下载后开始

页首链接指向已发布的 0.3.0 预览包，桌面与 Android 均支持线路、变电和独立设备工程。Windows 和 Android 源码的开发版本均为 0.3.2，详见 [desktop/package.json](desktop/package.json) 和 [app/package.json](app/package.json)。

| 平台 | 使用方法 |
| --- | --- |
| Windows x64 | 下载后完整解压 Portable ZIP，保留随包的 WebView2 运行时目录，运行 <code>GIM-Reader.exe</code>，打开本地 <code>.gim</code>。 |
| Android ARM64 | 支持 Android 10 及以上。解压发布附件并安装 APK，在应用内通过系统文件选择器导入本地 GIM 工程（线路、变电或独立设备）。 |

## 功能

使用说明见[桌面 UI](docs/desktop/ui.md)和[移动端 UI](docs/app/ui.md)。产品行为与已知限制见[桌面规格](docs/desktop/spec.md)、[移动端规格](docs/app/spec.md)和[问题清单](docs/open-issues.md)。

- **变电站**　浏览 IFC、DEV/MOD/STL 的三维模型，通过清册或工程树定位对象并查看属性和来源。Windows 提供对象显隐、楼层过滤、剖切和两点测距。
- **成套设备与接线（Windows）**　在 GIS、HGIS 和框架式电容器组内按相别查看部件。有对应接线数据时，可在实物和逻辑间隔之间双向定位。[操作示例](docs/desktop/ui.md#成套设备与接线)
- **舱体与柜内装置（Windows）**　在预制舱、开关柜和屏柜中查看内部装置、部件与独立安装的设备。重复使用同一模型的柜位可按编号或来源位置区分。[操作示例](docs/desktop/ui.md#舱体与柜内装置)
- **材料与附件（Windows）**　从箱体、灯具等材料查看内部附件。对物理上相连、清册中单列的同类材料，可查看上级装配、单列依据和计量声明。[操作示例](docs/desktop/ui.md#材料与附件)
- **输电线路**　浏览杆塔、物理档和跨越对象，通过工程树与工程图联动查看属性和来源。Android 支持现场定位、杆塔局部骨架预览和无底图离线浏览。
- **工程校验（Windows）**　在工具栏选择初步设计或施工图设计校验，按构件查看已证实的标准违规和依据，定位到模型并导出报告。[校验操作](docs/desktop/ui.md#校验工作台)
- **插件（Windows、Android）**　从「插件管理」安装签名 ZIP、测试连接并绑定工程。配套插件 `gim_dcp_plugin` 可按施工日期查询已绑定工程的站班会，查看记录和关联作业票。插件由有权限的用户单独安装。[插件运行说明](docs/architecture/platform.md#安全边界)
- **本地工程管理**　解析、索引和缓存均在本机完成。暖开复用有效的工程缓存。在线底图需要网络，无底图模式可离线查阅工程。

## 性能基线

Windows 0.3.2 的参考测试覆盖 6 个线路和 47 个变电有效输入。与 0.3.1 的参考值相比，冷开到完全结算合计从 1,474.556 秒增至 1,548.246 秒（+5.00%），暖开从 502.200 秒降至 356.471 秒（−29.02%）。两种打开方式合计节省 72.039 秒（3.64%）。暖开改善集中在变电。
完全结算包含缓存写入和后台任务。变电冷开首次可见合计提前 10.085 秒，基础几何齐备和工程树就绪分别延后 2.329 秒和 1.668 秒。详见[启动指标](docs/performance/startup-metrics.md)与[性能参考基线](docs/performance/baseline.md)，其中列出了测量环境、分组耗时、内存峰值和样本缺口。

## 开发与开源

- [开发指南](docs/development.md) · [架构](docs/architecture.md) · [验证](docs/validation.md) · [GIM 格式](docs/schema/README.md)
- [Windows 桌面应用](desktop/) · [Android 应用](app/) · [独立工具](tools/README.md)

源码采用 [MIT License](LICENSE)。发布包中的 [7-Zip 解码器](desktop/src-tauri/third_party/7zip/License.txt)遵循其第三方许可，源码可从 [7-Zip 官方下载页](https://www.7-zip.org/download.html)取得。在线底图数据归 [OpenStreetMap 贡献者](https://www.openstreetmap.org/copyright)或天地图所有。
[版本说明](CHANGELOG.md)列出各平台的功能与适用版本。

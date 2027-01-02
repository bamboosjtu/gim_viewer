# GIM Viewer

GIM Viewer 支持在 Windows 和 Android 上离线浏览变电站、输电线路和独立设备模型。打开变电站后，可以从工程树或清册选择设备，在三维视图中查看对应部件和数据来源。打开线路后，可以从地图选塔，查看整塔、邻档和纵断面。Windows 还支持第一人称巡视和离线工程校验。
[下载 Windows 0.3.0 预览版](https://github.com/bamboosjtu/gim_viewer/releases/tag/desktop-v0.3.0-preview) · [下载 Android 0.3.0 预览版](https://github.com/bamboosjtu/gim_viewer/releases/tag/android-v0.3.0-preview) · [全部发布](https://github.com/bamboosjtu/gim_viewer/releases)

## 界面预览

### 变电站浏览

![Windows 桌面版显示 110-B1-2 户外变电站，清册与对象属性中选中油浸式变压器](docs/screenshots/desktop-substation.png)

*Windows 0.3.0 开发版，打开 110 kV 户外变电站通用设计 110-B1-2 方案。左侧清册选中一台油浸式变压器，三维视图同步高亮，右侧显示对象属性。*

<img src="docs/screenshots/android-substation.png" width="300" alt="Android 0.3.0 显示 110-B1-2 户外变电站三维模型和底部导航">

*Android 0.3.0 开发版在模拟器上打开同一份 110-B1-2 GIM 文件，展示整站模型和工程树、详情入口。*

### 变电站巡视模式

![Windows 第一人称巡视，沿站内道路查看两侧设备，画面中央为准星](docs/screenshots/desktop-patrol.png)

*从 110-B1-2 变电站大门进入站区后，按 WASD 沿道路行走。将准星对准设备，按 F 查看属性。*

### 输电线路浏览

当前开发版在 Windows 和 Android 上都默认显示二维路径图。切到「三维模型」后，选塔可从接近人眼的高度仰看整塔，也可以查看邻档、塔基和挂点。「纵断面」支持切换连续区段、沿里程移动窗口和点塔定位。仅在二维地图中提供独立单塔预览。
离线时使用可确认的工程高程。配置天地图密钥并确认启用在线地形后，应用会向服务商请求选塔邻档的高程瓦片，服务商可获知相应区域。融合结果与导线弧垂仅供浏览。详见[线路三维与移动端边界](docs/architecture/line-mobile.md)。

![从地面仰视整塔，导线沿横担挂点延伸至相邻杆塔](docs/screenshots/desktop-powerline-eye-level.png)

*Windows 0.3.2 开发版的整塔视角。视点位于选塔中心地面以上 1.65 米，镜头后退以容纳整座杆塔。*

![Windows 线路三维视图和纵断面面板，橙线标出选中塔位，蓝线和绿线分别表示导地线和地面](docs/screenshots/desktop-powerline-3d.png)

*Windows 0.3.2 开发版实拍，塔号已匿名化。在纵断面上点选塔位，上方三维视图会定位到相应杆塔。*

![从地下仰视塔基，半透明的基础中可见地脚螺栓的锚固段](docs/screenshots/desktop-powerline-foundation.png)

*选择「塔基」后把镜头转到地面以下，可查看桩身和地脚螺栓。图中基础半透明显示，螺栓按模型给出的露头和锚固长度绘制。*

![Windows 无底图线路视图，左侧按耐张段列出杆塔和档距，右侧显示示例线路全景](docs/screenshots/desktop-powerline.png)

*Windows 0.3.0 打开虚构线路 GIM。左侧展开 P01 至 P12 所在的耐张段，右侧无底图工程图显示 12 个塔位和 11 段导线。*

<img src="docs/screenshots/android-powerline.png" width="300" alt="Android 无底图线路工程图，显示虚构杆塔编号和档线">

*Android 界面的无底图预览。画面只显示工程图，线路走向和杆塔编号均为虚构示例。*

### 独立设备浏览

![Windows 打开独立变压器 GIM 包，装配树选中油枕，三维同步高亮并显示属性](docs/screenshots/desktop-device.png)

*Windows 0.3.0 开发版打开主变压器通用模型。左侧装配树选中油枕，三维视图同步高亮，右侧显示部件属性。*

## 下载后开始

页首链接指向已发布的 0.3.0 预览包，桌面与 Android 均支持线路、变电和独立设备工程。Windows 和 Android 源码的开发版本均为 0.3.2，详见 [desktop/package.json](desktop/package.json) 和 [app/package.json](app/package.json)。

| 平台 | 使用方法 |
| --- | --- |
| Windows x64 | 下载后完整解压 Portable ZIP，保留随包的 WebView2 运行时目录，运行 <code>GIM-Reader.exe</code>，打开本地 <code>.gim</code>。 |
| Android ARM64 | 支持 Android 10 及以上。解压发布附件并安装 APK，在应用内通过系统文件选择器导入本地 GIM 工程（线路、变电或独立设备）。 |

## 功能

使用说明见[桌面 UI](docs/desktop/ui.md)和[移动端 UI](docs/app/ui.md)。产品行为与已知限制见[桌面规格](docs/desktop/spec.md)、[移动端规格](docs/app/spec.md)和[问题清单](docs/open-issues.md)。

- **变电站与独立设备**　浏览 IFC、DEV/MOD/STL 的三维模型，通过清册、工程树或装配树定位对象并查看属性和来源。Windows 提供对象显隐、楼层过滤、剖切和两点测距。
- **成套设备与接线（Windows）**　在 GIS、HGIS 和框架式电容器组内按相别查看部件。有对应接线数据时，可在实物和逻辑间隔之间双向定位。[操作示例](docs/desktop/ui.md#成套设备与接线)
- **舱体与柜内装置（Windows）**　在预制舱、开关柜和屏柜中查看内部装置、部件与独立安装的设备。重复使用同一模型的柜位可按编号或来源位置区分。[操作示例](docs/desktop/ui.md#舱体与柜内装置)
- **材料与附件（Windows）**　从箱体、灯具等材料查看内部附件。对物理上相连、清册中单列的同类材料，可查看上级装配、单列依据和计量声明。[操作示例](docs/desktop/ui.md#材料与附件)
- **输电线路**　浏览杆塔、物理档和跨越对象，通过工程树与工程图联动查看属性和来源。Android 支持现场定位、杆塔局部骨架预览和无底图离线浏览。
- **第一人称巡视（Windows）**　从站区入口或指定位置进入变电模型，沿站内道路、门洞和楼梯行走，检查准星所指对象。[巡视操作](docs/desktop/ui.md#第一人称巡视)
- **工程校验（Windows）**　在工具栏选择初步设计或施工图设计校验，按构件查看已证实的标准违规和依据，定位到模型并导出报告。[校验操作](docs/desktop/ui.md#校验工作台)
- **插件（Windows、Android）**　从「插件管理」安装签名 ZIP、测试连接并绑定工程。配套插件 `gim_dcp_plugin` 可按施工日期查询已绑定工程的站班会，查看记录和关联作业票。插件由有权限的用户单独安装。[插件运行说明](docs/architecture/platform.md#安全边界)
- **本地工程管理**　解析、索引和缓存均在本机完成。暖开复用有效的工程缓存。在线底图需要网络，无底图模式可离线查阅工程。

![DCP 站班会查询界面，展示虚构集合点、标段和作业票](docs/screenshots/dcp-demo.png)

*DCP 插件界面示例，使用虚构的工程、集合点、标段与作业票。*

## 性能基线

Windows 0.3.2 的参考测试覆盖 6 个线路和 47 个变电有效输入。与 0.3.1 的参考值相比，冷开到完全结算合计从 1,474.556 秒增至 1,548.246 秒（+5.00%），暖开从 502.200 秒降至 356.471 秒（−29.02%）。两种打开方式合计节省 72.039 秒（3.64%）。暖开改善集中在变电。
完全结算包含缓存写入和后台任务。变电冷开首次可见合计提前 10.085 秒，基础几何齐备和工程树就绪分别延后 2.329 秒和 1.668 秒。详见[启动指标](docs/performance/startup-metrics.md)与[性能参考基线](docs/performance/baseline.md)，其中列出了测量环境、分组耗时、内存峰值和样本缺口。

## 开发与开源

- [开发指南](docs/development.md) · [架构](docs/architecture.md) · [验证](docs/validation.md) · [GIM 格式](docs/schema/README.md)
- [Windows 桌面应用](desktop/) · [Android 应用](app/) · [独立工具](tools/README.md)

源码采用 [MIT License](LICENSE)。发布包中的 [7-Zip 解码器](desktop/src-tauri/third_party/7zip/License.txt)遵循其第三方许可，源码可从 [7-Zip 官方下载页](https://www.7-zip.org/download.html)取得。在线底图数据归 [OpenStreetMap 贡献者](https://www.openstreetmap.org/copyright)或天地图所有。
[版本说明](CHANGELOG.md)列出各平台的功能与适用版本。

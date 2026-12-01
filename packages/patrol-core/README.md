# 巡视核心

`@gim/patrol-core` 是可单独构建和安装的 ESM 包。输入几何采用工程坐标，Z 轴向上，长度单位为米。桌面巡视和碰撞 Worker 使用相同的包接口。宿主负责读取工程、缓存、绘制、键鼠输入和属性查看。

| 入口 | 用途 |
| --- | --- |
| `@gim/patrol-core/collision` | 将来源三角面编译为可缓存的 BVH，按实例矩阵测试落脚面和身体碰撞。 |
| `@gim/patrol-core/doors` | 识别门扇及其固定构件，构建门槛，计算开合变换，检查门洞通行。 |
| `@gim/patrol-core/navigation` | 第一人称尺寸、IFC 导航角色、工程坐标姿态与步进查询契约。 |
| `@gim/patrol-core/spatial` | Worker 和持久化共用的几何缓冲区契约。 |

在本目录运行 `npm ci`、`npm run build` 和 `npm test`。使用方提供兼容的 Three.js。构建输出位于 `dist/`，可通过 `npm pack` 单独交付。

IFC 导航分类参照 [GIM Blender](../../tools/gim_blender/README.md)。楼梯提供实际踏面，栏杆和墙体构成障碍，给排水管线保留模型显示。同层面间最多 30 mm 的小接缝按两侧支撑处理，两侧标高容差为 5 mm。楼梯踏面与相邻楼板交接处的实测缝约 80 mm，该类双侧同标高交接的上限取 90 mm。普通门按已放置来源几何的水平轮廓建立门扇、门槛和固定门框；有明确填充和开洞关系的门可关联到同一 IFC 中的宿主构件。DEV 碰撞采用独立的放置实例和来源三角面。

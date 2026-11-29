# Windows 归档读取依赖

当前随包文件来自 Igor Pavlov 发布的 7-Zip 22.01 x64 安装包。下表摘要按原始文件字节计算，已对照上游安装包中的两个条目。上游下载和许可见 [22.01 发布资产](https://github.com/ip7z/7zip/releases/download/22.01/7z2201-x64.exe) 与[分发许可](License.txt)。

| 文件 | SHA-256 |
| --- | --- |
| `7z2201-x64.exe` | `b055fee85472921575071464a97a79540e489c1c3a14b9bdfbdbab60e17f36e4` |
| `7z.exe` | `254cf6411d38903b2440819f7e0a847f0cfee7f8096cfad9e90fea62f42b0c23` |
| `7z.dll` | `73578f14d50f747efa82527a503f1ad542f9db170e2901eddb54d6bce93fc00e` |

更新时将新安装包下载至工作区 `tmp/`，提取两个文件后逐项比较摘要，更新许可、版本、发布资产地址和表格，再运行归档读取测试。

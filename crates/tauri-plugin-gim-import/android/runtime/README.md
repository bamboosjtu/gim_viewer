# Android 插件运行时

宿主原生端在检查安装身份、版本、权限和已验签包后调用 `IsolatedPluginRuntime.execute`。每次操作绑定一个非导出的隔离 Service 实例。Binder 传递文件描述符，入口源码、受控资源、作用域设置和请求经输入管道传递。进度与一条终态结果经独立输出管道传回。切换工程、停用和取消会撤销调用并释放隔离进程。Node 只在隔离进程加载。

`createRuntime({installationId, readSettings, readResource, datasetError, https})` 返回与共享 Plugin API 相同的 `query` 和 `dispose`。可选的 `testConnection` 由声明能力及宿主动作控制。资源名必须出现在授权资源表中；普通设置按 `installation` 或 `project` 读取，宿主给每次调用独立的本地上下文。

## 受控 HTTPS

宿主只将已验签 Manifest 的 HTTPS 目的域名授予该次请求。授权列表为空时不创建网络通道，调用 `https` 返回 `permission`。获准的请求通过单独的本地 socket 文件描述符传给宿主，使用平台证书信任和主机名校验。隔离 Service 自身没有 INTERNET 权限。

宿主进程内的 Broker 连接按次串行。取消在途操作会关闭它的通道，后续连接等待该 Broker 退出后才开始发送请求。

`https({method, url, headers?, body?})` 接受 HTTPS 默认 443 端口的 GET 和 POST。只允许精确获准的 DNS 主机名。POST 的 `body` 为 Base64，解码后最多 1 MiB；GET 没有请求正文。允许的请求头为 Accept、Accept-Language、Content-Type、Authorization、Cookie、If-None-Match、If-Modified-Since。宿主不共享系统或 WebView 的 Cookie，不跟随重定向，也不自动重试。调用总时限 30 秒，平台取消会同时取消在途请求。

响应为 `{status, headers, body}`。正文为 Base64，原始或解压后的响应正文最多 2 MiB。返回的头字段以小写键和数组值携带，仅包含 Content-Type、ETag、Last-Modified、Set-Cookie、Retry-After、Location。3xx 结果原样返回；后续每次请求均重新执行目的地授权。

## 构建和验证

Gradle 从 Node.js Mobile v18.20.4 官方发布获取 Android ZIP，校验完整归档及 ARM64 libnode 的固定 SHA-256，再使用 NDK 28.2.13676358 构建 JNI 桥。离线构建可将 `GIM_NODE_MOBILE_ARCHIVE` 指向同摘要的官方归档。上游 Node 和第三方许可随 APK 保存为 `assets/licenses/node-mobile-18.20.4.txt`，NDK 的 LLVM/libc++ 声明保存为 `assets/licenses/android-ndk-libcxx.txt`。此运行时支持 4 KiB 页 ARM64；对其它 ABI 或页大小，宿主报告当前运行时不可用，工程浏览继续可用。[官方发布](https://github.com/nodejs-mobile/nodejs-mobile/releases/tag/v18.20.4) · [对应版本的许可](https://github.com/nodejs-mobile/nodejs-mobile/blob/v18.20.4/LICENSE)

`node --test runtime/plugin-runner.test.cjs` 在本地 Node 检查入口、资源、设置、进度、失败收敛和未授权网络。Android 模块 JUnit 测试检查 HTTPS 授权、模拟响应、重定向、尺寸与取消。真实设备上的 Service、JNI、签名私包和远端业务分别验收。

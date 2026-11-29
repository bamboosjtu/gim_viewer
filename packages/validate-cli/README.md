# validateCLI

离线校验 GIM 并生成本地完整报告。开发环境使用 Node 22 与 Rust，先安装相邻共享包的锁定依赖。进入本目录执行以下命令。

```powershell
npm ci
npm run build
node dist/command.js --help
node dist/command.js station.gim --stage construction --model product --scope substation-basic --out station-validation.json
node dist/command.js line.gim --model generic --scope line-basic --entity-type line:TOWER --dimension attribute --format csv --out towers.csv
```

构建产物包含当前操作系统的 Rust 归档读取器。设置 `VALIDATE_RELEASE=1` 可构建优化版读取器。`npm pack` 将 dist 打入本地 npm 包，安装后命令名为 `validateCLI`。JSON 报告可放在工程旁，文件名采用 `<工程文件主名>-validation.json`。

内置范围为 `substation-basic` 和 `line-basic`，也能传入 v1 项目配置 JSON。可重复指定 `--entity-type` 或 `--dimension`。`local-full` 保留工程路径、原始值和证据地址。报告走标准输出或指定文件，运行诊断走标准错误。

| 退出码 | 含义 |
| --- | --- |
| 0 | 完整运行，所选范围有通过项且无覆盖缺口 |
| 1 | 已发布报告包含确定的失败项 |
| 2 | 配置、输入、执行或输出失败 |
| 3 | 已发布报告有待确认、部分完成、覆盖缺口或无可判项 |

import ts from "typescript";
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL(".", import.meta.url));
const load = (file) => JSON.parse(readFileSync(resolve(root, file), "utf8"));
const entries = load("package.json").exports;
// Check the emitted declaration surface and distinguish type-only re-exports using the shipped ESM.
const program = ts.createProgram(
  Object.values(entries).map((entry) => resolve(root, entry.types)),
  {
    module: ts.ModuleKind.NodeNext,
    moduleResolution: ts.ModuleResolutionKind.NodeNext,
  },
);
const checker = program.getTypeChecker();
const inventory = {};
for (const [path, entry] of Object.entries(entries)) {
  const file = program.getSourceFile(resolve(root, entry.types));
  const exports = checker
    .getExportsOfModule(checker.getSymbolAtLocation(file))
    .map((symbol) => symbol.name)
    .sort();
  const values = await import(new URL(entry.import, import.meta.url));
  if (Object.keys(values).some((name) => !exports.includes(name)))
    throw Error("Missing declaration for a runtime export at " + path);
  inventory[path] = Object.fromEntries(
    exports.map((name) => [
      name,
      Object.hasOwn(values, name) ? "value" : "type",
    ]),
  );
}
if (process.argv.includes("--list")) console.log(JSON.stringify(inventory));
else {
  const policy = load("api-contracts.json");
  const sections = [
    "# SDK API 清单",
    "",
    "稳定入口按本页契约交付；实验入口面向已列出的宿主，升级须复核。类型与运行值按 TypeScript 导出符号分别登记，跨入口重名分别列出。",
    "",
    "变更时在 `api-contracts.json` 登记符号与契约，再执行 `node api-surface.mjs --write`。构建会核对实际导出及本文。",
    "",
  ];
  for (const [path, surface] of Object.entries(inventory)) {
    const groups = policy.entries[path];
    const listed = Object.values(groups).flatMap((group) =>
      Object.values(group).flat(),
    );
    if (
      JSON.stringify(listed.sort()) !==
      JSON.stringify(Object.keys(surface).sort())
    )
      throw Error("Review exported symbols, tier and contract for " + path);
    sections.push(
      "## " + (path === "." ? "@gim/gim-sdk" : "@gim/gim-sdk/" + path.slice(2)),
      "",
    );
    for (const [profile, tiers] of Object.entries(groups)) {
      const c = policy.contracts[profile];
      if (
        !c ||
        ["input", "output", "units", "ownership", "failure", "consumer"].some(
          (key) => !c[key],
        )
      )
        throw Error("Incomplete API contract: " + profile);
      sections.push(
        "### " + profile,
        "",
        "| 输入前提 | 输出与状态 | 单位 | 所有权 | 失败粒度 | 消费者 |",
        "| --- | --- | --- | --- | --- | --- |",
        "| " +
          [c.input, c.output, c.units, c.ownership, c.failure, c.consumer].join(
            " | ",
          ) +
          " |",
        "",
      );
      for (const [tier, names] of Object.entries(tiers)) {
        if (!["stable", "experimental"].includes(tier))
          throw Error("Unknown API tier " + tier);
        for (const kind of ["value", "type"]) {
          const subset = names.filter((name) => surface[name] === kind);
          if (subset.length)
            sections.push(
              "- " +
                (tier === "stable" ? "稳定" : "实验") +
                " · " +
                (kind === "value" ? "运行值" : "类型") +
                "　" +
                subset.map((name) => "`" + name + "`").join("、"),
            );
        }
      }
      sections.push("");
    }
  }
  sections.push(
    "## 仅内部",
    "",
    "未列入八个公开入口的源码模块均属内部。包括 Boolean 遍历与放置函数 `booleanPostorder`、`placeBooleanMesh` 和 IFC 局部缓冲转换 `localTemplate`。宿主使用对应的几何能力入口。",
    "",
  );
  const doc = sections.join("\n"),
    path = resolve(root, "API.md");
  if (process.argv.includes("--write")) writeFileSync(path, doc);
  else if (readFileSync(path, "utf8").replaceAll("\r\n", "\n") !== doc)
    throw Error(
      "SDK API list changed. Review api-contracts.json and regenerate API.md",
    );
}

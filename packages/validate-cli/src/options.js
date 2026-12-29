import { readFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { isKnownEntityType, profiles } from "@gim/validate-core";

const stages = ["preliminary", "construction"],
  models = ["generic", "product", "assembly"];
const options = {
  inventory: { type: "string" },
  stage: { type: "string" },
  "expected-sha256": { type: "string" },
  model: { type: "string" },
  scope: { type: "string" },
  format: { type: "string", default: "json" },
  out: { type: "string" },
  dimension: { type: "string", multiple: true },
  "entity-type": { type: "string", multiple: true },
  help: { type: "boolean", short: "h" },
  version: { type: "boolean" },
};
export function commandOptions(args) {
  const { values: v, positionals } = parseArgs({
    args,
    options,
    allowPositionals: true,
  });
  if (v.help || v.version) return { help: v.help, version: v.version };
  if (positionals.length !== 1) throw new Error("需要一个 GIM 输入文件");
  if (
    v["expected-sha256"] !== undefined &&
    !/^[a-f0-9]{64}$/i.test(v["expected-sha256"])
  )
    throw new Error("无效的工程 SHA-256");
  const stage = v.stage ?? "preliminary";
  if (!stages.includes(stage))
    throw new Error("设计阶段须为 preliminary 或 construction");
  const modelType = stage === "preliminary" ? "generic" : "product";
  if (v.model && v.model !== modelType)
    throw new Error("模型深度由设计阶段确定，--model 与设计阶段不符");
  if (v.model && !models.includes(v.model)) throw new Error("未知模型类型");
  if (!["json", "csv"].includes(v.format))
    throw new Error("输出格式须为 json 或 csv");
  if (v.dimension?.some((x) => !["attribute", "geometry"].includes(x)))
    throw new Error("未知校验维度");
  if (v.dimension?.includes("geometry"))
    throw new Error("本期仅支持属性存在性检查");
  if (v["entity-type"]?.some((id) => !isKnownEntityType(id)))
    throw new Error("未知实体类型，请核对 --entity-type");
  return {
    inventory: v.inventory,
    input: positionals[0],
    expectedSha256: v["expected-sha256"]?.toLowerCase(),
    defaults: { stage, modelType },
    format: v.format,
    out: v.out,
    scope: v.scope,
    filters: {
      entityTypes: [...new Set(v["entity-type"] ?? [])],
      dimensions: [...new Set(v.dimension ?? ["attribute"])],
    },
  };
}

export async function readProfile(argument) {
  if (!argument) return undefined;
  const builtin = profiles.find((p) => p.id === argument);
  if (builtin) return builtin;
  if (!/\.json$/i.test(argument)) throw new Error("未知交付配置 " + argument);
  const p = JSON.parse(await readFile(argument, "utf8"));
  const known = profiles.filter((row) => row.discipline === p.discipline);
  const items = new Set(
    known.flatMap((row) => [...row.includedItems, ...row.excludedItems]),
  );
  if (
    !known.length ||
    typeof p.id !== "string" ||
    !p.id ||
    typeof p.edition !== "string" ||
    !p.edition ||
    !Array.isArray(p.includedItems) ||
    !Array.isArray(p.excludedItems) ||
    [...p.includedItems, ...p.excludedItems].some((k) => !items.has(k)) ||
    p.includedItems.some((k) => p.excludedItems.includes(k))
  )
    throw new Error("交付配置无效");
  if (p.objectContexts !== undefined && !Array.isArray(p.objectContexts))
    throw new Error("objectContexts 必须是数组");
  for (const c of p.objectContexts ?? []) {
    if (
      !(c.targetId || c.sourceId) ||
      (c.stage && !stages.includes(c.stage)) ||
      (c.modelType && !models.includes(c.modelType)) ||
      Object.values(c.conditions ?? {}).some((x) => typeof x !== "boolean")
    )
      throw new Error("无效的对象上下文");
    if (!/^[a-f0-9]{64}$/.test(p.input?.sha256) || !p.input?.magic)
      throw new Error("对象配置缺少工程身份");
  }
  return p;
}

import { fieldEvidence } from "./evidence.js";
import { fingerprint } from "./identity.js";

// Advisory only. Scope, stage, level and parent type have already been checked
// by the presence evaluator. Never replace the audited presence result.
const policy = {
  battery: [
    "电压等级",
    "电源类型",
    "电源制式",
    "供电制式",
    "交直流类型",
    "交直流",
    "额定电压",
  ],
  medium: [
    "用途",
    "类别",
    "介质",
    "传输介质",
    "线缆类型",
    "电缆类型",
    "电压适用性",
    "供电导体",
    "是否含供电导体",
  ],
  ctRows: [50, 51, 52, 57, 58, 59],
  phase: "present.d8d2acf13403f65bc659",
  cable: ["present.cd5fbb11a7ca81af0a24", "present.6abe1a79a8a111dc9cc0"],
  policy: "applicability-v1",
};
export const reviewFingerprint = fingerprint(policy);
const applicable = "applicable",
  pending = "pending",
  excluded = "not-applicable";
function battery(values) {
  const kinds = new Set();
  for (const value of values) {
    const text = value.replace(/\s/g, "").toUpperCase();
    if (/^(?:AC|交流)(?:[0-9.]+K?V)?$/.test(text)) kinds.add("ac");
    else if (/^(?:DC|直流)(?:[0-9.]+K?V)?$/.test(text)) kinds.add("dc");
    else if (/交流|直流|AC|DC|混合/.test(text)) kinds.add("unknown");
  }
  if (kinds.size !== 1 || kinds.has("unknown"))
    return [pending, "制式缺失、混合或冲突，需按端子复核"];
  return kinds.has("dc")
    ? [excluded, "明确直流蓄电池，核对极性和端子，不以交流相序代填"]
    : [applicable, "交流侧按相序检查"];
}
function cable(rows) {
  let optical = false,
    passive = false,
    power = false,
    mixed = false;
  for (const row of rows) {
    const v = String(row.raw).trim();
    if (/^(?:光缆|尾缆|光纤|纯光纤|纯光|光介质|无供电导体[，,]纯光纤)$/.test(v))
      optical = true;
    if (
      /^(?:无供电导体(?:[，,]纯光纤)?|不含供电导体)$/.test(v) ||
      (/供电导体/.test(row.key) && /^(?:无|否|false|0)$/i.test(v))
    )
      passive = true;
    if (
      /^(?:电力电缆|供电电缆|有供电导体|含供电导体)$/.test(v) ||
      (/供电导体/.test(row.key) && /^(?:有|是|true|1)$/i.test(v))
    )
      power = true;
    if (/混合|光电|复合|PoE|网线|同轴|信号线/i.test(v)) mixed = true;
  }
  if (mixed || (power && (optical || passive)))
    return [pending, "介质混合、信号用途或供电证据冲突"];
  if (power) return [applicable, "供电导体证据明确"];
  if (optical && passive) return [excluded, "纯光且无供电导体，需专业确认豁免"];
  return [
    pending,
    optical ? "光介质，仍需证明是否含供电导体" : "未确认介质或供电用途",
  ];
}
function subjectEvidence(index, e, fields) {
  return [
    ...new Map(
      ["工程属性", "技术属性"]
        .flatMap((section) => fieldEvidence(index, e, section, fields))
        .map((r) => [r.locationId, r]),
    ).values(),
  ];
}
function decision(index, e, r) {
  if (e.discipline !== "substation") return;
  if (r.id === policy.phase) {
    const evidence = subjectEvidence(index, e, policy.battery);
    return { evidence, result: battery(evidence.map((v) => String(v.raw))) };
  }
  if (policy.cable.includes(r.id)) {
    const evidence = subjectEvidence(index, e, policy.medium);
    return { evidence, result: cable(evidence) };
  }
  if (
    r.sheet === "交流罐式断路器" &&
    r.parentTypeId === "equipment:actankbreaker" &&
    ["equipment:electromagneticta", "equipment:electronicta"].includes(
      e.entityTypeId,
    ) &&
    policy.ctRows.includes(r.row)
  ) {
    return {
      evidence: [],
      result: [
        pending,
        r.row >= 58
          ? "表 B.34 续表，核定机构所属对象和每台或每相粒度"
          : "核对 CT 型式、绕组和防护适用条件",
      ],
    };
  }
}
export function reviewCondition(index, e, owner, rule, issue) {
  const item = decision(index, e, rule);
  if (!item) return;
  const [state, reason] = item.evidence.some((v) => !v.complete)
    ? [pending, "来源区段不完整，不能确认适用性"]
    : item.result;
  return {
    entityId: e.id,
    ownerId: owner.id,
    ruleId: rule.id,
    field: rule.key,
    ...(issue ? { issueId: issue.issueId } : {}),
    state,
    reason,
    evidence: item.evidence,
  };
}

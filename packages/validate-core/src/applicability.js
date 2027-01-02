import { fieldEvidence } from "./evidence.js";

const policy = {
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
  cable: ["present.cd5fbb11a7ca81af0a24", "present.6abe1a79a8a111dc9cc0"],
  supply: ["供货方式", "供货类型", "采购方式", "供货方", "供货单位"],
};

function confirmed(index, entity, fields, accepts) {
  const rows = ["工程属性", "技术属性"].flatMap((section) =>
    fieldEvidence(index, entity, section, fields),
  );
  return (
    rows.length > 0 &&
    rows.every((r) => r.complete && accepts(String(r.raw).trim(), r.key))
  );
}

function powerCable(value, key) {
  return (
    /^(?:电力电缆|供电电缆|有供电导体|含供电导体)$/.test(value) ||
    (/供电导体/.test(key) && /^(?:有|是|true|1)$/i.test(value))
  );
}

// The workbooks enable stage-specific presence checks. A project option,
// unresolved host binding or ambiguous supply condition is not a mandate.
export function ruleApplies(index, entity, rule) {
  if (rule.check !== "present") return false;
  if (rule.condition === "owner-supplied")
    return confirmed(index, entity, policy.supply, (v) =>
      /^(?:甲供|甲方供货|甲方供应|甲方)$/.test(v),
    );
  if (rule.condition) return false;
  if (policy.cable.includes(rule.id))
    return confirmed(index, entity, policy.medium, powerCable);
  if (
    rule.sheet === "交流罐式断路器" &&
    rule.parentTypeId === "equipment:actankbreaker" &&
    ["equipment:electromagneticta", "equipment:electronicta"].includes(
      entity.entityTypeId,
    ) &&
    policy.ctRows.includes(rule.row)
  )
    return false;
  return true;
}

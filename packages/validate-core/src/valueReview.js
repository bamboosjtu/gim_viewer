import { fieldEvidence } from "./evidence.js";
import { fingerprint } from "./identity.js";

const policy = {
  version: "parameter-review-v1",
  voltage: ["V", "kV"],
  current: ["A", "mA", "kA"],
  length: ["mm", "cm", "m"],
  phase: ["A", "B", "C", "O"],
  socketRange: "(0,4]",
};
export const valueFingerprint = fingerprint(policy);
const number = "[-+]?(?:\\d+(?:\\.\\d*)?|\\.\\d+)(?:[eE][-+]?\\d+)?";
const single = new RegExp("^(" + number + ")\\s*([a-zA-Z孔]*)$");
function scalar(text, units) {
  const m = single.exec(text);
  if (!m || !Number.isFinite(Number(m[1]))) return "非有限数或格式不符";
  if (m[2] && !units.includes(m[2])) return "单位或量纲待核";
}
function quantity(text, units) {
  const reason = scalar(text, units);
  if (!reason) return;
  const pieces = text
    .replace(/^(?:[<>]=|[≤≥<>]|不大于|不小于)\s*/, "")
    .split(/\s*(?:~|～|至|—)\s*/);
  if (pieces.length <= 2 && pieces.every((p) => !scalar(p, units)))
    return "范围或限值需确认字段语义";
  return reason;
}
function socket(text) {
  const reason = scalar(text, ["孔"]);
  if (reason) return reason;
  const n = Number(single.exec(text)[1]);
  if (!Number.isInteger(n)) return "孔数必须为整数，组合件需复核粒度";
  if (!(n > 0 && n <= 4)) return "孔数超出单项范围 (0,4]，组合件需复核粒度";
}
function dimensions(text, axes) {
  const parts = text.split(/\s*[×xX*]\s*/);
  if (parts.length !== axes) return "单值或三轴尺寸粒度待核";
  if (parts.some((p) => scalar(p, policy.length))) return "尺寸格式或量纲待核";
}
function validator(e, r) {
  if (e.entityTypeId === "material:plug" && r.key === "孔数") return socket;
  if (e.entityTypeId === "material:cable" && ["电压", "载流量"].includes(r.key))
    return (t) =>
      quantity(t, r.key === "电压" ? policy.voltage : policy.current);
  if (e.entityTypeId === "equipment:groupbattery" && r.key === "相序")
    return (t) => (policy.phase.includes(t) ? undefined : "相序不在约定枚举内");
  if (
    e.entityTypeId === "equipment:drytypetransformer" &&
    [19, 20, 21].includes(r.row)
  )
    return (t) => {
      const reason = quantity(t, policy.voltage);
      if (reason) return reason;
      if (!Number.isInteger(Number(single.exec(t)[1])))
        return "原表整型与小数电压口径待核，保留原始精度";
    };
  if (e.entityTypeId === "equipment:hgis" && [28, 29, 30, 31].includes(r.row))
    return (t) => dimensions(t, r.row === 31 ? 3 : 1);
  if (
    /^equipment:(?:electromagnetic|electronic)ta$/.test(e.entityTypeId) &&
    /电流比|变比/.test(r.key)
  )
    return (t) =>
      /[、,，;；]|\d-\d/.test(t) ? "多变比需按绕组或档位复核" : undefined;
}
function evidence(text, rule) {
  const m = single.exec(text);
  const parsed =
    m && Number.isFinite(Number(m[1]))
      ? { parsed: Number(m[1]), unit: m[2] || null }
      : {};
  const common = { sheet: rule.sheet, row: rule.row, ...parsed };
  if (rule.key === "孔数")
    return { ...common, expected: policy.socketRange + " 整数" };
  if (rule.key === "相序")
    return { ...common, expected: policy.phase.join("/") };
  if (rule.key === "载流量")
    return { ...common, expected: policy.current.join("/") };
  if (rule.key.includes("电压"))
    return { ...common, expected: policy.voltage.join("/") };
  if (rule.key.includes("尺寸"))
    return {
      ...common,
      expected: policy.length.join("/"),
      components: text.split(/\s*[×xX*]\s*/).slice(0, 4),
    };
  return common;
}
export function reviewValue(index, entity, owner, rule, review, result) {
  if (entity.discipline !== "substation") return;
  const check = validator(entity, rule);
  if (!check) return;
  for (const row of fieldEvidence(index, entity, rule.section, [rule.key])) {
    const text = String(row.raw ?? "").trim();
    if (!text) continue;
    result.checked++;
    const reason = !row.complete
      ? "来源不完整，需核对原值"
      : (check(text) ??
        (review?.state === "not-applicable"
          ? "已填值与适用条件不一致"
          : undefined));
    if (reason)
      result.rows.push({
        state: "review",
        ...evidence(text, rule),
        entityId: entity.id,
        ownerId: owner.id,
        ruleId: rule.id,
        field: rule.key,
        reason,
        locationId: row.locationId,
        raw: row.raw,
      });
  }
}

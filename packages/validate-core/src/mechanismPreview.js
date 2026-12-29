import { fieldEvidence } from "./evidence.js";
import { fingerprint } from "./identity.js";
import { mismatch } from "./componentContext.js";

import policy from "../catalog/v1/mechanism-preview.json" with { type: "json" };

// Disabled workbook rows never enter the released presence requirements.
export const mechanism = policy.componentTypeId;
const { paths, fields } = policy;
export const previewFingerprint = fingerprint(policy);

function addRoles(text, roles) {
  const local = text
    .split(/[·|＞>]/)
    .at(-1)
    .trim();
  if (/主刀|隔离开关(?:操作|操动)?机构/.test(local)) roles.add("mainBlade");
  if (/地刀|接地开关(?:操作|操动)?机构/.test(local)) roles.add("earthBlade");
  if (/断路器/.test(local)) roles.add("breaker");
}

export function mechanismContext(index, e) {
  const roles = new Set(),
    phases = new Set();
  function label(text) {
    addRoles(text, roles);
    for (const m of text.matchAll(/([ABC])相/gi))
      phases.add(m[1].toUpperCase());
  }
  label(e.name ?? "");
  const evidence = fieldEvidence(index, e, "部件技术属性", [
    "部件名称",
    "工程中名称",
    "机构角色",
    "功能角色",
    "相序",
    "相别",
    "PHASE",
    "PHASELABEL",
  ]);
  for (const item of evidence) {
    if (!item.complete) continue;
    const text = String(item.raw).trim();
    if (/^(?:相序|相别|PHASE|PHASELABEL)$/.test(item.key)) {
      const phase = text.toUpperCase().replace(/相$/, "");
      if (/^(?:A|B|C|ABC)$/.test(phase)) phases.add(phase);
    } else label(text);
  }
  return {
    role:
      roles.size > 1 ? "conflict" : (roles.values().next().value ?? "unknown"),
    phase:
      phases.size > 1 ? "conflict" : (phases.values().next().value ?? null),
    roleLocationIds: evidence.map((x) => x.locationId),
  };
}

function trialField(index, e, path, offset) {
  const key = fields[offset];
  const values = fieldEvidence(
    index,
    e,
    "部件技术属性",
    [key],
    (row, scope) =>
      scope.carrier === "FAM" &&
      ["设计参数", "部件技术属性", "技术属性"].includes(
        row.section ?? scope.selector.section,
      ),
  );
  const state = values.some((x) => x.complete)
    ? "present"
    : values.length
      ? "incomplete"
      : "missing";
  return {
    key,
    row: path.first + offset,
    state,
    locationIds: values.map((x) => x.locationId),
    values: values.map((x) => String(x.raw)),
  };
}
export function previewMechanism(index, e, row, stage) {
  if (stage !== policy.stage || row.status !== "hostMismatch") return;
  if (!paths.some((p) => p.parentTypeId === row.ownerTypeId))
    return { reason: "owner" };
  if (row.state !== "complete") return { reason: "path" };
  if (row.phase === "conflict") return { reason: "phase" };
  const path = paths.find((p) => !mismatch(p, row));
  if (!path)
    return {
      reason: paths.some(
        (p) =>
          p.parentTypeId === row.ownerTypeId &&
          p.directParentTypeId === row.parentTypeId,
      )
        ? "role"
        : "parent",
    };
  return {
    sheet: path.sheet,
    fields: fields.map((_, i) => trialField(index, e, path, i)),
  };
}

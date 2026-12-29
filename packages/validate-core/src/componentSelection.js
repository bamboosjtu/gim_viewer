import { componentContexts, mismatch } from "./componentContext.js";
import { fieldEvidence } from "./evidence.js";

export function inFilter(types, owner, e) {
  return (
    !types.size || types.has(owner?.entityTypeId) || types.has(e.entityTypeId)
  );
}

function skip(e, owner, active, types, blocked) {
  if (!active) return ["excluded", "scope"];
  if (!inFilter(types, owner, e)) return ["excluded", "filter"];
  if (owner?.level !== "instance") return ["unowned", "ownerMissing"];
  if (!e.entityTypeId) return ["untyped", "typeMissing"];
  if (e.sourceIds?.some((id) => blocked.has(id))) return ["blocked", "source"];
}

// The reason stays local to the selector. Only selected rules reach the report.
function selectRules(rules, stage, context) {
  const selected = [];
  const skipped = [];
  let mismatchReason;
  for (const rule of rules) {
    const enabled = rule.stages.includes(stage);
    const reason = enabled ? mismatch(rule, context) : "stage";
    if (reason) {
      if (enabled) mismatchReason ??= reason;
      skipped.push({ ruleId: rule.id, reason });
    } else selected.push(rule);
  }
  if (selected.length) return { status: "checked", rules: selected, skipped };
  return {
    status: mismatchReason ? "hostMismatch" : "noRule",
    reason: mismatchReason ?? (skipped.length ? "stage" : "noComponentRule"),
    rules: selected,
    skipped,
  };
}

export function componentSelection(
  project,
  byId,
  catalog,
  stage,
  types,
  active,
  index,
) {
  const blocked = new Set(project.blockedSources ?? []);
  const context = componentContexts(byId, project.assemblyRoots);
  const definitions = new Map();
  return function select(e, owner) {
    const exclusion = skip(e, owner, active, types, blocked);
    if (exclusion)
      return {
        status: exclusion[0],
        reason: exclusion[1],
        rules: [],
        skipped: [],
      };
    const type = e.entityTypeId;
    if (!definitions.has(type)) {
      const rules = [
        ...new Map(
          (catalog[type]?.requirements ?? [])
            .filter((r) => r.level === "component")
            .map((r) => [r.id, r]),
        ).values(),
      ];
      const enabled = rules.filter((r) => r.stages.includes(stage));
      definitions.set(type, {
        rules,
        needsPath: enabled.some(
          (r) => r.directParentTypeId || r.ancestorTypeId || r.role,
        ),
        needsRole: enabled.some((r) => r.role),
      });
    }
    const { rules, needsPath, needsRole } = definitions.get(type);
    const host = needsPath
      ? context(e, owner)
      : { ownerTypeId: owner.entityTypeId };
    if (needsRole && host.state === "complete")
      host.role =
        type === "component:operating_mechanism_box"
          ? mechanismRole(index(), e)
          : e.role;
    return selectRules(rules, stage, host);
  };
}

function addRoles(text, roles) {
  const local = text
    .split(/[·|＞>]/)
    .at(-1)
    .trim();
  if (/主刀|隔离开关(?:操作|操动)?机构/.test(local)) roles.add("mainBlade");
  if (/地刀|接地开关(?:操作|操动)?机构/.test(local)) roles.add("earthBlade");
  if (/断路器/.test(local)) roles.add("breaker");
}

function mechanismRole(index, e) {
  const roles = new Set();
  addRoles(e.name ?? "", roles);
  const evidence = fieldEvidence(index, e, "部件技术属性", [
    "部件名称",
    "工程中名称",
    "机构角色",
    "功能角色",
  ]);
  for (const item of evidence) {
    if (item.complete) addRoles(String(item.raw), roles);
  }
  return roles.size === 1 ? roles.values().next().value : undefined;
}

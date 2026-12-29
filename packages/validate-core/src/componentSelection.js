import { componentContexts, mismatch } from "./componentContext.js";
import {
  mechanism,
  mechanismContext,
  previewMechanism,
  previewFingerprint,
} from "./mechanismPreview.js";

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

// The returned rule objects are the sole execution plan. Reasons are
// retained even for partially selected rule sets.
function selectRules(row, rules, stage) {
  const selected = [];
  let candidate = false;
  for (const rule of rules) {
    const enabled = rule.stages.includes(stage);
    if (enabled) candidate = true;
    const reason = enabled ? mismatch(rule, row) : "stage";
    if (reason) row.skipped.push({ ruleId: rule.id, reason });
    else selected.push(rule);
  }
  row.matched = selected.map((r) => r.id);
  if (selected.length) row.status = "checked";
  else if (candidate) {
    row.status = "hostMismatch";
    row.reason = row.skipped.find((s) => s.reason !== "stage").reason;
  } else {
    row.status = "noRule";
    row.reason = row.skipped.length ? "stage" : "noComponentRule";
  }
  return selected;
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
  const counts = {
    total: 0,
    checked: 0,
    unowned: 0,
    untyped: 0,
    blocked: 0,
    noRule: 0,
    hostMismatch: 0,
    excluded: 0,
  };
  const blocked = new Set(project.blockedSources ?? []);
  const context = componentContexts(byId, project.assemblyRoots);
  const review = {
    advisory: true,
    fingerprint: previewFingerprint,
    stage,
    rows: [],
    rules: [],
    trial: { components: 0, checked: 0, present: 0, missing: 0, incomplete: 0 },
  };
  const requirements = ruleDirectory(catalog, review);
  function select(e, owner) {
    const row = {
      id: e.id,
      name: e.name || "未命名部件",
      ownerId: e.ownerId ?? null,
      parentId: e.parentId ?? null,
      ownerName: owner?.name ?? null,
      entityTypeId: e.entityTypeId ?? null,
      ...context(e, owner),
      ...(e.sourceIds?.length &&
      (e.sourceIds.length !== 1 || e.sourceIds[0] !== e.id)
        ? { sourceIds: e.sourceIds }
        : {}),
      paths: [...(paths.get(e.id) ?? [])],
      matched: [],
      skipped: [],
    };
    const exclusion = skip(e, owner, active, types, blocked);
    let selected = [];
    if (exclusion) [row.status, row.reason] = exclusion;
    else {
      if (e.entityTypeId === mechanism)
        Object.assign(row, mechanismContext(index(), e));
      selected = selectRules(row, requirements(e.entityTypeId), stage);
      if (e.entityTypeId === mechanism)
        row.preview = previewMechanism(index(), e, row, stage);
    }
    if (row.preview?.fields) {
      review.trial.components++;
      for (const f of row.preview.fields) {
        review.trial.checked++;
        review.trial[f.state]++;
      }
    }
    review.rows.push(row);
    counts.total++;
    counts[row.status]++;
    return selected;
  }
  const paths = familyPaths(project, byId);
  return { counts, review, select };
}

function ruleDirectory(catalog, review) {
  const definitions = new Map();
  return function requirements(type) {
    if (!definitions.has(type)) {
      const rules = [
        ...new Map(
          (catalog[type]?.requirements ?? [])
            .filter((r) => r.level === "component")
            .map((r) => [r.id, r]),
        ).values(),
      ];
      definitions.set(type, rules);
      for (const {
        id,
        sheet,
        row,
        parentTypeId,
        directParentTypeId,
        ancestorTypeId,
        role,
      } of rules)
        review.rules.push({
          id,
          sheet,
          row,
          parentTypeId,
          directParentTypeId,
          ancestorTypeId,
          role,
        });
    }
    return definitions.get(type);
  };
}

function familyPaths(project, byId) {
  // Keep source evidence for skipped components as well. Never build the
  // attribute index just to describe an excluded scope.
  const paths = new Map();
  for (const s of project.scopeCoverage) {
    if (s.carrier !== "FAM" || !s.sourcePath) continue;
    for (const id of s.entityIds ?? []) {
      if (byId.get(id)?.level !== "component") continue;
      if (!paths.has(id)) paths.set(id, new Set());
      paths.get(id).add(s.sourcePath);
    }
  }
  return paths;
}

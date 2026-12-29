function index(rows, key) {
  const ids = new Set(rows.map((row) => row[key]));
  if (ids.size !== rows.length) throw Error("报告标识重复：" + key);
  return ids;
}
export function verifyIssueReport(r) {
  const locations = index(r.locations, "locationId"),
    refs = index(r.references, "referenceId"),
    scopes = index(r.scopeCoverage, "scopeId"),
    ds = index(r.diagnostics, "diagnosticId");
  const resolve = (ids, table) => {
    for (const id of ids ?? [])
      if (!table.has(id)) throw Error("报告关联缺失：" + id);
  };
  const check = (row) => {
    resolve(row.locationIds, locations);
    resolve(row.scopeIds, scopes);
    resolve(row.referenceIds, refs);
    resolve(row.diagnosticIds, ds);
  };
  for (const ref of r.references) {
    resolve([ref.fromLocationId, ...ref.toLocationIds], locations);
    const n = new Set(ref.toLocationIds).size;
    if (
      n !== ref.toLocationIds.length ||
      (ref.status === "resolved"
        ? n !== 1
        : ref.status === "ambiguous"
          ? n < 2
          : n !== 0)
    )
      throw Error("来源引用状态不一致");
  }
  for (const row of [...r.scopeCoverage, ...r.diagnostics]) check(row);
  index(r.failedEntities, "entityKey");
  const hierarchy = index(r.modelHierarchy ?? [], "id");
  for (const node of r.modelHierarchy ?? []) resolve(node.parentIds, hierarchy);
  const ids = new Set();
  let unidentified = 0;
  for (const e of r.failedEntities) {
    if (!e.identity.entityTypeId) unidentified++;
    resolve(e.identity.locationIds, locations);
    resolve(e.identity.modelGroupIds, hierarchy);
    const kinds = new Set();
    for (const i of e.issues) {
      if (ids.has(i.issueId)) throw Error("重复问题标识");
      ids.add(i.issueId);
      kinds.add(i.failureKind);
      check(i);
      resolve(
        i.evidence.map((x) => x.locationId),
        locations,
      );
    }
    if (
      kinds.size !== e.failureKinds.length ||
      e.failureKinds.some((k) => !kinds.has(k))
    )
      throw Error("实体问题分类不一致");
    if (r.assessment === "attribute-presence") {
      const names = new Set(e.issues.map((i) => i.item));
      if (
        e.identity.level !== "instance" ||
        [...kinds].some(
          (k) => k !== "RULE_VIOLATION" && k !== "EVIDENCE_UNAVAILABLE",
        ) ||
        e.issues.some((i) => i.dimension !== "attribute") ||
        names.size !== e.missingAttributes.length ||
        e.missingAttributes.some((name) => !names.has(name))
      )
        throw Error("实体缺失属性不一致");
    }
    if (
      !r.assessment &&
      !e.identity.entityTypeId &&
      !kinds.has("IDENTITY_UNRESOLVED")
    )
      throw Error("缺少识别失败原因");
  }
  if (r.valueReview?.rows.length > r.valueReview?.checked)
    throw Error("值型检查计数不一致");
  for (const row of r.valueReview?.rows ?? [])
    resolve([row.locationId], locations);
  for (const row of r.applicability?.rows ?? []) {
    if (row.issueId) resolve([row.issueId], ids);
    resolve(
      row.evidence.map((e) => e.locationId),
      locations,
    );
  }
  const s = r.summary;
  verifyCoverage(s);
  if (
    s.failedEntityCount !== r.failedEntities.length ||
    (!r.assessment && s.unidentifiedEntityCount !== unidentified) ||
    s.candidateEntityCount !== s.passedEntityCount + s.failedEntityCount ||
    s.identifiedEntityCount + s.unidentifiedEntityCount !==
      s.candidateEntityCount ||
    s.issueCount !== ids.size ||
    s.failedRuleCount > s.checkedRuleCount
  )
    throw Error("实体报告汇总不一致");
  return r;
}

function verifyCoverage(s) {
  const fields = [
    "checkedEntityCount",
    "uncheckedEntityCount",
    "checkedPassedEntityCount",
    "uncheckedNoRuleCount",
    "scopeExcludedCount",
    "uncheckedUnidentifiedCount",
    "ruleCoverageRate",
  ];
  if (!fields.some((k) => Object.hasOwn(s, k))) return;
  if (
    fields.some((k) => !Object.hasOwn(s, k)) ||
    s.checkedEntityCount + s.uncheckedEntityCount !== s.candidateEntityCount ||
    s.checkedPassedEntityCount + s.failedEntityCount !== s.checkedEntityCount ||
    s.checkedEntityCount > s.checkedRuleCount ||
    (s.genericEntityCount ?? 0) > s.candidateEntityCount ||
    s.uncheckedNoRuleCount +
      s.scopeExcludedCount +
      s.uncheckedUnidentifiedCount !==
      s.uncheckedEntityCount ||
    s.ruleCoverageRate !==
      (s.candidateEntityCount
        ? s.checkedEntityCount / s.candidateEntityCount
        : null)
  )
    throw Error("实体报告覆盖汇总不一致");
}

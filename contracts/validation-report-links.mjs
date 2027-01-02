function index(rows, key) {
  const ids = new Set(rows.map((row) => row[key]));
  if (ids.size !== rows.length) throw Error("报告标识重复：" + key);
  return ids;
}
export function verifyIssueReport(r) {
  const locations = index(r.locations, "locationId"),
    scopes = index(r.scopeCoverage, "scopeId");
  const resolve = (ids, table) => {
    for (const id of ids ?? [])
      if (!table.has(id)) throw Error("报告关联缺失：" + id);
  };
  index(r.failedEntities, "entityKey");
  const hierarchy = index(r.modelHierarchy ?? [], "id");
  for (const node of r.modelHierarchy ?? []) resolve(node.parentIds, hierarchy);
  const ids = new Set(),
    subjects = new Set();
  for (const e of r.failedEntities) {
    if (subjects.has(e.identity.id)) throw Error("构件重复");
    subjects.add(e.identity.id);
    resolve(e.identity.locationIds, locations);
    resolve(e.identity.modelGroupIds, hierarchy);
    const names = new Set();
    for (const issue of e.issues) {
      if (ids.has(issue.issueId)) throw Error("重复问题标识");
      if (
        issue.failureKind !== "RULE_VIOLATION" ||
        !issue.ruleId ||
        !issue.sourceRef ||
        !issue.scopeIds.length
      )
        throw Error("缺少违规条目或依据");
      ids.add(issue.issueId);
      names.add(issue.item);
      resolve(issue.scopeIds, scopes);
      resolve(
        issue.evidence.map((x) => x.locationId),
        locations,
      );
    }
    if (
      names.size !== e.missingAttributes.length ||
      e.missingAttributes.some((name) => !names.has(name))
    )
      throw Error("构件缺失属性不一致");
  }
  const s = r.summary;
  if (
    r.runStatus !== "COMPLETE" ||
    r.verdict !== (r.failedEntities.length ? "FAIL" : "PASS") ||
    s.failedEntityCount !== r.failedEntities.length ||
    s.candidateEntityCount !== s.passedEntityCount + s.failedEntityCount ||
    s.issueCount !== ids.size ||
    s.failedRuleCount !== ids.size ||
    s.failedRuleCount > s.checkedRuleCount
  )
    throw Error("构件报告汇总不一致");
  return r;
}

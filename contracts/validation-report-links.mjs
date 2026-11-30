const statuses = ["PASS", "FAIL", "NEEDS_REVIEW", "NOT_APPLICABLE"];
function index(rows, key) {
  const result = new Map();
  for (const row of rows) {
    if (result.has(row[key])) throw new Error("重复标识 " + row[key]);
    result.set(row[key], row);
  }
  return result;
}
function links(ids, items) {
  for (const id of ids)
    if (!items.has(id)) throw new Error("报告引用缺失 " + id);
}
const groupKey = (r) => JSON.stringify([r.entityTypeId, r.dimension]);
const zero = () => ({ PASS: 0, FAIL: 0, NEEDS_REVIEW: 0, NOT_APPLICABLE: 0 });
function equalCounts(expected, actual) {
  if (statuses.some((k) => expected[k] !== actual[k]))
    throw new Error("报告计数与结果不符");
}
function checkSummary(report, groups, total) {
  equalCounts(report.summary.byStatus, total);
  if (groups.size !== report.summary.byTypeDimension.length)
    throw new Error("类型维度计数不符");
  for (const g of report.summary.byTypeDimension) {
    const key = groupKey(g);
    if (!groups.has(key)) throw new Error("未知的类型维度汇总");
    equalCounts(g.byStatus, groups.get(key));
    groups.delete(key);
  }
  const quality = total.FAIL
    ? "HAS_FAILURES"
    : !total.PASS
      ? "NEEDS_REVIEW"
      : total.NEEDS_REVIEW
        ? "MIXED"
        : "PASS";
  if (report.summary.qualityStatus !== quality)
    throw new Error("工程质量摘要与结果不符");
  if (
    report.runStatus === "COMPLETE" &&
    report.coverage.incompleteScopeIds.length
  )
    throw new Error("执行状态与未完成范围不符");
}
export function reportIndexes(report) {
  if (report.entities) report = unpackEntityTargets(report);
  const locations = index(report.locations, "locationId"),
    references = index(report.references, "referenceId"),
    diagnostics = index(report.diagnostics, "diagnosticId"),
    scopes = index(report.scopeCoverage, "scopeId"),
    results = index(report.results, "resultId"),
    groups = new Map(),
    total = zero();
  for (const ref of references.values()) {
    links([ref.fromLocationId, ...ref.toLocationIds], locations);
    const n = new Set(ref.toLocationIds).size;
    if (
      n !== ref.toLocationIds.length ||
      (ref.status === "resolved"
        ? n !== 1
        : ref.status === "ambiguous"
          ? n < 2
          : n !== 0)
    )
      throw new Error("引用状态与候选数不符");
  }
  for (const d of diagnostics.values()) {
    links(d.scopeIds, scopes);
    links(d.locationIds, locations);
    links(d.referenceIds, references);
  }
  for (const s of scopes.values()) {
    links(s.referenceIds, references);
    links(s.diagnosticIds, diagnostics);
  }
  links(report.coverage.incompleteScopeIds, scopes);
  for (const row of results.values()) {
    if (!row.target) throw Error("报告缺少检查目标");
    links(row.scopeIds, scopes);
    links(row.diagnosticIds, diagnostics);
    links(row.referenceIds, references);
    for (const e of row.evidence) links([e.locationId], locations);
    const k = groupKey(row),
      c = groups.get(k) ?? zero();
    c[row.status]++;
    total[row.status]++;
    groups.set(k, c);
  }
  checkSummary(report, groups, total);
  if (report.summary.byEntity) checkEntitySummary(report);
  return { locations, references, diagnostics, scopes, results };
}

function checkEntitySummary(report) {
  const byKey = new Map();
  for (const r of report.results) {
    const key = JSON.stringify([r.entityTypeId, r.target.level, r.target.id]);
    const group = byKey.get(key) ?? { attribute: zero(), geometry: zero() };
    group[r.dimension][r.status]++;
    byKey.set(key, group);
  }
  for (const entity of report.summary.byEntity) {
    const key = JSON.stringify([
      entity.entityTypeId,
      entity.level,
      entity.entityId,
    ]);
    const group = byKey.get(key);
    if (!group) throw Error("实体汇总存在重复或未知目标");
    equalCounts(group.attribute, entity.attribute);
    equalCounts(group.geometry, entity.geometry);
    byKey.delete(key);
  }
  if (byKey.size) throw Error("实体汇总缺少检查目标");
}

// A report can carry many rules for one large assembly. Store the exact target once,
// including the instance subset used when a template has multiple effective contexts.
export function packEntityTargets(report) {
  const entities = [],
    keys = new Map(),
    byObject = new WeakMap();
  const results = report.results.map(({ target, ...row }) => {
    let ref = byObject.get(target);
    if (ref === undefined) {
      const key = JSON.stringify([row.entityTypeId, target]);
      ref = keys.get(key);
      if (ref === undefined) {
        ref = entities.length;
        entities.push({ entityTypeId: row.entityTypeId, target });
        keys.set(key, ref);
      }
      byObject.set(target, ref);
    }
    return { ...row, entityId: target.id, targetRef: ref };
  });
  return { ...report, entities, results };
}

export function unpackEntityTargets(report) {
  if (!report.entities) {
    if (report.results.some((row) => !row.target))
      throw Error("报告缺少实体索引");
    return report;
  }
  const { entities, results, ...rest } = report;
  return {
    ...rest,
    results: results.map(({ entityId, targetRef, ...row }) => {
      const entity = entities[targetRef];
      if (
        row.target ||
        !Number.isSafeInteger(targetRef) ||
        !entity ||
        entity.target.id !== entityId ||
        entity.entityTypeId !== row.entityTypeId
      )
        throw Error("报告实体关联不匹配");
      return { ...row, target: entity.target };
    }),
  };
}

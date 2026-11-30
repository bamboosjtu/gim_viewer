import { entityKey, rollupEngineeringEntities } from "./entityRollup.js";
import inventory from "../catalog/v1/legacy-entity-coverage.json" with { type: "json" };
import { fingerprint } from "./identity.js";
import { evaluateObservation } from "./checks.js";

const books = {
  attribute: "GIM实体属性细度表.xlsx",
  geometry: "GIM实体几何细度表.xlsx",
};
const labels = {
  IDENTITY_UNRESOLVED: "无法确认标准实体类型",
  RULE_VIOLATION: "工程值不符合要求",
  EVIDENCE_UNAVAILABLE: "所需证据不完整",
  SOURCE_AMBIGUOUS: "来源或归属存在歧义",
  APPLICABILITY_UNRESOLVED: "必检条件缺少明确依据",
  RULE_COVERAGE_GAP: "当前规则库未覆盖必检要求",
};
const safeName = (name) =>
  typeof name === "string" &&
  name.trim() &&
  !/^(?:[\[{]|(?:dev|ifc|whole|cbm|line|attribute):|[\da-f-]{30,}$)/i.test(
    name,
  ) &&
  !/[\\/]|\.(?:dev|fam|cbm|ifc|mod)$/i.test(name)
    ? name
    : undefined;
function displayName(entity) {
  const name = safeName(entity.name);
  if (!name || !entity.sourceIds.some((id) => id.startsWith("ifc:")))
    return name;
  // Some IFC exporters append their internal object number to the label.
  const parts = name
    .replace(/[:：]\d{5,}$/, "")
    .split(/[:：]/)
    .map((value) => value.trim())
    .filter(Boolean);
  return [...new Set(parts)].join(" · ") || name;
}
export class EntityAssessment {
  entities = new Map();
  checkedRuleCount = 0;
  failedRuleCount = 0;
  constructor(project, profile, filters, customCatalog) {
    this.project = project;
    this.profile = profile;
    this.filters = filters;
    this.customCatalog = customCatalog;
    this.partial = project.scopeCoverage.some(
      (s) =>
        s.collectionRequired ||
        s.readStatus === "failed" ||
        s.parseStatus === "failed",
    );
    this.parents = new Map(
      project.relations
        .filter((x) => x.kind === "component-of")
        .map((x) => [x.from, x.to]),
    );
    this.targets = new Map(
      [...project.entities, ...(project.unidentifiedEntities ?? [])].map(
        (e) => [e.id, e],
      ),
    );
    this.bySource = new Map();
    for (const l of project.locations) {
      const rows = this.bySource.get(l.sourceId) ?? [];
      // Entity navigation uses object placements. Property/quantity rows remain
      // associated with their finding and do not become duplicate model addresses.
      const address = l.address;
      if (
        ["dev", "line", "ifc", "file"].includes(address.kind) &&
        address.propertyId === undefined &&
        address.propertySetId === undefined &&
        address.field === undefined
      )
        rows.push(l);

      if (rows.length) this.bySource.set(l.sourceId, rows);
    }
  }
  admit(e) {
    if (
      this.profile &&
      (this.profile.discipline !== e.discipline ||
        !this.profile.includedItems.includes(e.discipline + ".equipment") ||
        this.profile.excludedItems.includes(e.discipline + ".equipment"))
    )
      return;
    if (
      this.filters.entityTypes.length &&
      !this.filters.entityTypes.includes(e.entityTypeId)
    )
      return;
    const key = entityKey(e);
    if (this.entities.has(key)) return this.entities.get(key);
    const row = { entityKey: key, target: e, issues: [] };
    this.entities.set(key, row);
    if (!e.entityTypeId)
      this.issue(row, "IDENTITY_UNRESOLVED", {
        dimension: "identity",
        item: "实体识别",
        message: e.identityReason || labels.IDENTITY_UNRESOLVED,
      });
    return row;
  }
  describe(e, key, issues, typeDirectory = inventory) {
    const displayTypeName =
      typeDirectory[e.entityTypeId]?.name ||
      e.displayTypeName ||
      (e.entityTypeId ? "工程实体" : "未识别类型");
    const parent = this.targets.get(this.parents.get(e.id));
    const locations = e.sourceIds.flatMap((id) => this.bySource.get(id) ?? []);
    const row = {
      entityKey: key,
      verdict: "FAIL",
      identity: {
        id: e.id,
        displayName:
          displayName(e) || (e.entityTypeId ? displayTypeName : "未命名实体"),
        displayTypeName,
        entityTypeId: e.entityTypeId ?? null,
        discipline: e.discipline,
        level: e.level,
        sourceIds: e.sourceIds,
        locationIds: [...new Set(locations.map((l) => l.locationId))],
        sourceName: e.name ?? null,
        modelGroupIds: this.project.modelHierarchy
          ? [
              ...new Set(
                e.sourceIds.flatMap((s) => [
                  ...(this.project.modelHierarchy.bySource.get(s) ?? []),
                ]),
              ),
            ]
          : undefined,
        candidates: e.identityCandidates ?? [],
      },
      relationships: {
        parentEntityKey: parent ? entityKey(parent) : null,
        parentName: safeName(parent?.name) ?? null,
        relatedInstances: e.level === "template" ? e.devices : [],
      },
      issues: [],
    };
    return { ...row, issues };
  }
  issue(entity, kind, fields) {
    const issueId = fingerprint([
      entity.entityKey,
      kind,
      fields.ruleId,
      fields.dimension,
      fields.item,
      fields.sourceRef,
      fields.recordAddress,
      fields.effectiveContext,
      fields.relatedInstances?.map((x) => x.id).sort(),
    ]);
    entity.issues.push({
      issueId,
      failureKind: kind,
      message: labels[kind],
      ruleId: null,
      sourceRef: null,
      expected: null,
      actual: null,
      evidence: [],
      scopeIds: [],
      referenceIds: [],
      diagnosticIds: [],
      ...fields,
    });
  }
  coverage(e, dim, defined, applicableLevel) {
    const row = this.admit(e);
    if (!row) return;
    if (!defined && applicableLevel) {
      this.issue(row, "RULE_COVERAGE_GAP", {
        dimension: dim,
        item: dim === "attribute" ? "属性规则覆盖" : "几何规则覆盖",
      });
      this.partial = true;
      return;
    }
    if (this.customCatalog || !applicableLevel) return;
    const stage =
      this.project.context.designStage ?? this.project.context.defaults?.stage;
    for (const [sheet, requirements] of inventory[e.entityTypeId]?.sheets[
      dim
    ] ?? []) {
      const gaps = requirements.filter(
        ([, , stages]) => !stages.length || !stage || stages.includes(stage),
      );
      if (!gaps.length) continue;
      this.issue(row, "RULE_COVERAGE_GAP", {
        dimension: dim,
        item: sheet + " · 尚未实现的要求",
        message: gaps.length + " 项要求缺少可执行覆盖",
        sourceRef: { workbook: books[dim], sheet, row: gaps[0][0] },
        requirements: gaps.map(([row, item]) => ({ row, item })),
      });
      this.partial = true;
    }
  }
  assess(rule, target, context, applicable, observations, conditions) {
    const entity = this.entities.get(entityKey(target));
    if (!entity || applicable === "NOT_APPLICABLE") return;
    const required = rule.requirement === "required";
    if (applicable !== "APPLICABLE" && !required) return;
    let checked = false,
      failed = false;
    for (const obs of observations) {
      const present =
        obs.state === "found" &&
        obs.value !== null &&
        obs.value !== undefined &&
        (typeof obs.value !== "string" || !!obs.value.trim());
      if (!required && !present && obs.state !== "ambiguous") continue;
      checked = true;
      const status =
        applicable === "APPLICABLE"
          ? evaluateObservation(rule, obs, conditions)
          : undefined;
      const kind = classifyIssue(
        obs,
        status,
        required,
        applicable,
        this.refs,
        present,
      );
      if (!kind) continue;
      failed = true;
      if (kind === "EVIDENCE_UNAVAILABLE" && obs.collectionGap !== false)
        this.partial = true;
      this.issue(entity, kind, {
        dimension: rule.dimension,
        item: rule.item,
        ruleId: rule.ruleId,
        sourceRef: rule.sourceRef,
        expected: rule.expected,
        actual: obs.raw ?? null,
        message:
          obs.reason ||
          (kind === "RULE_VIOLATION"
            ? !present
              ? "缺少必填内容：" + rule.item
              : "实际值不符合要求：" + rule.item
            : labels[kind]),
        recordAddress: obs.recordAddress,
        effectiveContext: context,
        relatedInstances: target.level === "template" ? target.devices : [],
        evidence: obs.evidence,
        referenceIds: obs.referenceIds ?? [],
        scopeIds: obs.scopes.map((s) => s.scopeId),
        diagnosticIds: [
          ...new Set(obs.scopes.flatMap((s) => s.diagnosticIds ?? [])),
        ],
      });
    }
    if (checked) this.checkedRuleCount++;
    if (failed) this.failedRuleCount++;
  }
  finish() {
    const { rows: all, unbound } = rollupEngineeringEntities(
      this.entities.values(),
      this.project,
    );
    const failedEntities = all
      .filter((e) => e.issues.length)
      .map((e) => this.describe(e.target, e.entityKey, e.issues))
      .sort((a, b) => a.entityKey.localeCompare(b.entityKey));
    for (const e of failedEntities) {
      e.issues.sort((a, b) => a.issueId.localeCompare(b.issueId));
      e.failureKinds = [...new Set(e.issues.map((i) => i.failureKind))].sort();
    }
    const unidentified = all.filter((e) => !e.target.entityTypeId).length;
    return {
      failedEntities,
      runStatus: this.partial || unbound.length ? "PARTIAL" : "COMPLETE",
      unbound,
      summary: {
        candidateEntityCount: all.length,
        identifiedEntityCount: all.length - unidentified,
        unidentifiedEntityCount: unidentified,
        passedEntityCount: all.length - failedEntities.length,
        failedEntityCount: failedEntities.length,
        issueCount: failedEntities.reduce((n, e) => n + e.issues.length, 0),
        checkedRuleCount: this.checkedRuleCount,
        failedRuleCount: this.failedRuleCount,
      },
    };
  }
}

function classifyIssue(obs, status, required, applicable, refs, present) {
  if (applicable !== "APPLICABLE") return "APPLICABILITY_UNRESOLVED";
  if (
    obs.state === "ambiguous" ||
    obs.referenceIds?.some((id) => refs?.get(id)?.status === "ambiguous")
  )
    return "SOURCE_AMBIGUOUS";
  if (status === "FAIL") return "RULE_VIOLATION";
  if (required && (!obs.complete || obs.state === "unavailable"))
    return "EVIDENCE_UNAVAILABLE";
  if (status === "NEEDS_REVIEW")
    return present ? "EVIDENCE_UNAVAILABLE" : "RULE_VIOLATION";
  if (required && obs.state === "missing" && status !== "PASS")
    return "RULE_VIOLATION";
}

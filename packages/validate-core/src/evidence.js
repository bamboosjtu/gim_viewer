function append(map, key, value) {
  const list = map.get(key) ?? [];
  list.push(value);
  map.set(key, list);
}
const bucket = (target, key) => JSON.stringify([target, key]);

export function evidenceIndex(snapshot) {
  const attributes = new Map(),
    lineLabels = new Map(),
    geometries = new Map(),
    byOwner = new Map();
  const scopes = new Map(snapshot.scopeCoverage.map((s) => [s.scopeId, s]));
  const lineOwners = new Set(
    snapshot.entities
      .filter((entity) => entity.discipline === "line")
      .map((entity) => entity.id),
  );
  for (const s of scopes.values())
    for (const id of s.entityIds ?? []) append(byOwner, id, s);
  for (const a of snapshot.attributes) {
    for (const key of new Set(a.keys))
      append(attributes, bucket(a.entityId, key), a);
    if (lineOwners.has(a.entityId) && a.keys[0])
      append(lineLabels, bucket(a.entityId, a.keys[0].replace(/\s+/g, "")), a);
  }
  for (const g of snapshot.representations)
    append(geometries, bucket(g.entityId, g.key), g);
  const refs = new Map(
    (snapshot.references ?? []).map((r) => [r.referenceId, r]),
  );
  return { attributes, lineLabels, geometries, byOwner, scopes, refs };
}
const ok = (s) =>
  s.readStatus === "complete" && s.parseStatus === "ok" && s.referencesComplete;
function physicalSection(scope, rule) {
  const section = scope.selector.section;
  const expected = rule.evidenceRequired.section;
  if (
    section === expected ||
    (rule.check === "endpoints" && section?.startsWith("P/R:"))
  )
    return true;
  if (
    scope.carrier !== "FAM" ||
    rule.discipline !== "substation" ||
    rule.dimension !== "attribute"
  )
    return false;
  if (rule.presenceOnly && scope.selector.capability === "fam-attributes")
    return true;
  if (section === "工程信息") return expected === "工程属性";
  return (
    section === "设计参数" &&
    (expected === "技术属性" ||
      (rule.targetLevel === "component" && expected === "部件技术属性"))
  );
}
const entityLevel = (rule) =>
  rule.targetLevel === "template" ? "type" : "instance";
const ifcAttributeRoles = new Map([
  ["工程属性", "engineering"],
  ["工程信息", "engineering"],
  ["技术属性", "technical"],
  ["部件技术属性", "technical"],
  ["模板技术属性", "technical"],
  ["工程量", "quantity"],
]);

function matchesIfcLevel(scope, rule) {
  return (
    rule.dimension === "attribute" &&
    scope.carrier === "IFC" &&
    scope.selector.capability === "ifc-properties" &&
    scope.selector.applicability === entityLevel(rule)
  );
}
function allowed(s, rule) {
  if (!s || !rule.evidenceRequired.carriers.includes(s.carrier)) return false;
  if (rule.dimension !== "attribute" || s.carrier !== "IFC")
    return physicalSection(s, rule);
  if (!matchesIfcLevel(s, rule)) return false;
  const propertyRole = ifcAttributeRoles.get(rule.evidenceRequired.section);
  return (
    propertyRole !== undefined &&
    (s.selector.propertySetsEmpty === true ||
      s.selector.propertyRole === propertyRole)
  );
}

export function observations(index, entity, rule) {
  const loc = bucket(entity.id, rule.key),
    geom = rule.dimension === "geometry";
  const source = geom ? index.geometries : index.attributes;
  const input = source.get(loc) ?? [];
  // Line FAM preserves both display label and machine key. Only accept case variants
  // when the original standard label independently identifies the same field.
  const labelMatches =
    !geom && entity.discipline === "line" && rule.key !== rule.item
      ? (
          index.lineLabels.get(
            bucket(entity.id, rule.item.replace(/\s+/g, "")),
          ) ?? []
        ).filter((a) =>
          a.keys.some((k) => k?.toLowerCase() === rule.key.toLowerCase()),
        )
      : [];

  const owned = index.byOwner.get(entity.id) ?? [];
  const scopes = owned.filter((s) => allowed(s, rule));
  const labels = rule.evidenceRequired.labelsForSharedKey;
  const named = labels
    ? (index.attributes.get(bucket(entity.id, rule.item)) ?? [])
    : [];
  const candidates = [...new Set([...input, ...labelMatches, ...named])].filter(
    (f) => allowed(index.scopes.get(f.scopeId), rule),
  );
  const relevant = labels
    ? candidates.filter(
        (record) =>
          record.keys.includes(rule.item) &&
          !labels.some(
            (label) => label !== rule.item && record.keys.includes(label),
          ),
      )
    : candidates;
  const blockers = owned.filter((s) => blocksRequirement(index, s, rule));
  const unclassified = rule.evidenceRequired.carriers.includes("IFC")
    ? owned.filter(
        (s) =>
          matchesIfcLevel(s, rule) &&
          s.selector.propertyRole === "unknown" &&
          !s.selector.propertySetsEmpty,
      )
    : [];
  const dependencies = [...new Set([...scopes, ...blockers, ...unclassified])];
  const referenceIds = [
    ...new Set(
      blockers
        .flatMap((s) => s.referenceIds)
        .filter((id) => isBlockingRef(index.refs.get(id), rule)),
    ),
  ].sort();
  const closed =
    scopes.length > 0 &&
    !blockers.length &&
    !unclassified.length &&
    scopes.every(ok);
  if (labels && !relevant.some((record) => String(record.raw ?? "").trim())) {
    const unknown = candidates.filter(
      (record) =>
        labels.filter((label) => record.keys.includes(label)).length !== 1,
    );
    if (unknown.length)
      return [
        {
          state: "ambiguous",
          complete: closed,
          reason: "共享字段键缺少可区分的属性标签",
          scopes: dependencies,
          referenceIds,
          raw: unknown.map((record) => record.raw),
          evidence: unknown.map((record) => ({
            locationId: record.locationId,
            raw: record.raw,
          })),
        },
      ];
  }
  if (geom && relevant.length) {
    if (rule.check !== "representation")
      return relevant.map((item) => recordObservation(index, item));
    const present = relevant.filter((item) => item.value === true);
    const absent =
      closed &&
      entity.sourceIds.length > 0 &&
      entity.sourceIds.every((id) =>
        scopes.some(
          (s) =>
            s.sourceId === id && s.emptyEvidence === "no-source-representation",
        ),
      );

    return [
      {
        state: present.length ? "found" : absent ? "missing" : "unavailable",
        collectionGap: !closed,
        value: present.length > 0,
        complete: closed,
        scopes: dependencies,
        referenceIds,
        evidence: relevant.map((item) => ({ locationId: item.locationId })),
        raw: present.length ? true : null,
      },
    ];
  }
  if (geom && !relevant.length && !closed) {
    const evaluated = owned.filter(
      (s) => s.selector.capability === "ifc-geometry",
    );
    if (evaluated.length) {
      const shapes = index.geometries.get(bucket(entity.id, "源表示")) ?? [];
      const complete = evaluated.every(ok) && !blockers.length;
      return [
        {
          state: "unavailable",
          complete,
          collectionGap: !complete,
          scopes: [...new Set([...evaluated, ...dependencies])],
          referenceIds,
          evidence: shapes.map((x) => ({ locationId: x.locationId })),
          raw: null,
          reason: complete
            ? "已取得整体表示，但当前几何证据不能识别要求的部位"
            : "IFC 几何求值未完成",
        },
      ];
    }
  }
  if (!relevant.length) {
    return [
      {
        state: closed ? "missing" : "unavailable",
        complete: closed,
        scopes: dependencies,
        referenceIds,
        evidence: [],
        raw: null,
      },
    ];
  }
  return attributeObservation(
    rule,
    relevant,
    closed,
    dependencies,
    referenceIds,
  );
}

function attributeObservation(
  rule,
  relevant,
  closed,
  dependencies,
  referenceIds,
) {
  if (rule.check === "present" && rule.presenceOnly) {
    const value = relevant
      .map((a) =>
        Object.hasOwn(a, "normalizedValue") ? a.normalizedValue : a.raw,
      )
      .find((v) => v != null && (typeof v !== "string" || v.trim()));
    return [
      {
        state: "found",
        value,
        complete: closed,
        scopes: dependencies,
        referenceIds,
        evidence: relevant.map((a) => ({
          locationId: a.locationId,
          key: a.keys.at(-1),
          raw: a.raw,
        })),
      },
    ];
  }
  const values = new Set(relevant.map((a) => a.normalizedValue ?? a.raw));
  const value = relevant[0].normalizedValue ?? relevant[0].raw;
  return [
    {
      state: values.size === 1 ? "found" : "ambiguous",
      value,
      complete: closed,
      rawTypes: [...new Set(relevant.map((a) => a.rawType).filter(Boolean))],
      scopes: dependencies,
      referenceIds,
      evidence: relevant.map((a) => ({
        locationId: a.locationId,
        key: a.keys.at(-1),
        raw: a.raw,
        unit: a.unit,
        ...(a.propertySetName === undefined
          ? {}
          : {
              propertySetName: a.propertySetName,
              propertyRole: a.propertyRole,
              applicability: a.applicability,
            }),
      })),
      raw:
        values.size === 1
          ? {
              raw: relevant[0].raw,
              unit: relevant[0].unit,
              normalized: relevant[0].normalizedValue,
            }
          : Array.from(values).sort(),
    },
  ];
}

function blocksRequirement(index, scope, rule) {
  if (scope.selector.section !== "references") return false;
  if (!scope.referencesComplete) return true;
  return scope.referenceIds.some((id) =>
    isBlockingRef(index.refs.get(id), rule),
  );
}
function isBlockingRef(ref, rule) {
  if (!ref || ref.status === "resolved") return false;
  const carrier = ref.rawValue
    .replace(/\$$/, "")
    .split(".")
    .pop()
    .toUpperCase();
  return rule.evidenceRequired.carriers.includes(carrier);
}

function recordObservation(index, item) {
  const scope = index.scopes.get(item.scopeId);
  return {
    state: "found",
    value: item.value,
    complete: ok(scope) && item.complete !== false,
    scopes: [scope],
    evidence: [{ locationId: item.locationId, raw: item.raw }],
    recordAddress: item.recordAddress,
    raw:
      item.raw === undefined
        ? item.value
        : { raw: item.raw, parsed: item.value },
  };
}

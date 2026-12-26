function append(map, key, value) {
  const list = map.get(key) ?? [];
  list.push(value);
  map.set(key, list);
}
const bucket = (target, key) => JSON.stringify([target, key]);

export function evidenceIndex(snapshot) {
  const attributes = new Map(),
    lineLabels = new Map(),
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
  const refs = new Map(
    (snapshot.references ?? []).map((r) => [r.referenceId, r]),
  );
  return { attributes, lineLabels, byOwner, scopes, refs };
}
const ok = (s) =>
  s.readStatus === "complete" && s.parseStatus === "ok" && s.referencesComplete;
function physicalSection(scope, rule) {
  const section = scope.selector.section;
  const expected = rule.section;
  if (section === expected) return true;
  if (scope.carrier !== "FAM" || rule.discipline !== "substation") return false;
  if (scope.selector.capability === "fam-attributes") return true;
  if (section === "工程信息") return expected === "工程属性";
  return (
    section === "设计参数" &&
    (expected === "技术属性" ||
      (rule.level === "component" && expected === "部件技术属性"))
  );
}
const entityLevel = (rule) => (rule.level === "template" ? "type" : "instance");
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
    scope.carrier === "IFC" &&
    scope.selector.capability === "ifc-properties" &&
    scope.selector.applicability === entityLevel(rule)
  );
}
function allowed(s, rule) {
  if (!s || !rule.carriers.includes(s.carrier)) return false;
  if (s.carrier !== "IFC") return physicalSection(s, rule);
  if (!matchesIfcLevel(s, rule)) return false;
  const propertyRole = ifcAttributeRoles.get(rule.section);
  return (
    propertyRole !== undefined &&
    (s.selector.propertySetsEmpty === true ||
      s.selector.propertyRole === propertyRole)
  );
}

const hasAttributeValue = (value) =>
  value != null && (typeof value !== "string" || !!value.trim());

export function attributeObservation(index, entity, field) {
  const rule = {
    ...field,
    discipline: entity.discipline,
    carriers: entity.discipline === "line" ? ["FAM"] : ["FAM", "IFC"],
  };
  const input = index.attributes.get(bucket(entity.id, rule.key)) ?? [];
  // Line FAM preserves both display label and machine key. Only accept case variants
  // when the original standard label independently identifies the same field.
  const labelMatches =
    entity.discipline === "line" && rule.key !== rule.item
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
  const relevant = [...new Set([...input, ...labelMatches])].filter((f) =>
    allowed(index.scopes.get(f.scopeId), rule),
  );
  const blockers = owned.filter((s) => blocksRequirement(index, s, rule));
  const unclassified = rule.carriers.includes("IFC")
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
  return {
    value: relevant
      .map((a) =>
        Object.hasOwn(a, "normalizedValue") ? a.normalizedValue : a.raw,
      )
      .find(hasAttributeValue),
    complete: closed,
    scopes: dependencies,
    referenceIds,
    evidence: relevant.map((a) => ({
      locationId: a.locationId,
      key: a.keys.at(-1),
      raw: a.raw,
    })),
  };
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
  return rule.carriers.includes(carrier);
}

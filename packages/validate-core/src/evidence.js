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

function physicalSection(scope, rule, discipline) {
  const section = scope.selector.section;
  const expected = rule.section;
  if (section === expected) return true;
  if (discipline !== "substation") return false;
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
function allowed(scope, rule, discipline) {
  if (!scope) return false;
  if (scope.carrier === "FAM") return physicalSection(scope, rule, discipline);
  if (discipline === "line" || !matchesIfcLevel(scope, rule)) return false;
  const role = ifcAttributeRoles.get(rule.section);
  return (
    role !== undefined &&
    (scope.selector.propertySetsEmpty === true ||
      scope.selector.propertyRole === role)
  );
}

function hasValue(attribute) {
  const value = Object.hasOwn(attribute, "normalizedValue")
    ? attribute.normalizedValue
    : attribute.raw;
  return value != null && (typeof value !== "string" || !!value.trim());
}

export function missingAttributeEvidence(index, entity, rule) {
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

  const candidates = labelMatches.length
    ? new Set([...input, ...labelMatches])
    : input;
  const evidence = [];
  for (const attribute of candidates) {
    if (!allowed(index.scopes.get(attribute.scopeId), rule, entity.discipline))
      continue;
    if (hasValue(attribute)) return;
    evidence.push({
      locationId: attribute.locationId,
      key: attribute.keys.at(-1),
      raw: attribute.raw,
    });
  }

  return { ...sourceLinks(index, entity, rule), evidence };
}

// Attach source context only for missing values. Neither unresolved references
// nor unclassified IFC sets can satisfy the rule or change its verdict.
function sourceLinks(index, entity, rule) {
  const scopeIds = [];
  const unknown = [];
  const referenceIds = new Set();
  for (const scope of index.byOwner.get(entity.id) ?? []) {
    if (allowed(scope, rule, entity.discipline)) scopeIds.push(scope.scopeId);
    else if (scope.selector.section === "references") {
      for (const id of scope.referenceIds) {
        const ref = index.refs.get(id);
        if (!ref || ref.status === "resolved") continue;
        if (
          /\.fam\$?$/i.test(ref.rawValue) ||
          (entity.discipline !== "line" && /\.ifc\$?$/i.test(ref.rawValue))
        ) {
          referenceIds.add(id);
          if (scopeIds.at(-1) !== scope.scopeId) scopeIds.push(scope.scopeId);
        }
      }
    } else if (
      entity.discipline !== "line" &&
      matchesIfcLevel(scope, rule) &&
      scope.selector.propertyRole === "unknown" &&
      !scope.selector.propertySetsEmpty
    )
      unknown.push(scope.scopeId);
  }
  return {
    scopeIds: scopeIds.concat(unknown),
    referenceIds: [...referenceIds].sort(),
  };
}

/** Only read evidence owned by the exact subject, at a permitted level.
 * Reject incomplete values as positive proof of an applicability exception. */
export function fieldEvidence(index, entity, section, keys, accept) {
  const rows = new Set();
  for (const key of keys) {
    for (const row of index.attributes.get(bucket(entity.id, key)) ?? []) {
      const scope = index.scopes.get(row.scopeId);
      if (
        allowed(scope, { section, level: entity.level }, entity.discipline) &&
        (!accept || accept(row, scope)) &&
        hasValue(row)
      )
        rows.add(row);
    }
  }
  return [...rows].map((row) => {
    const scope = index.scopes.get(row.scopeId);
    return {
      locationId: row.locationId,
      key: row.keys.find((k) => keys.includes(k)),
      raw: row.raw,
      complete:
        scope.readStatus === "complete" &&
        scope.parseStatus === "ok" &&
        scope.referencesComplete !== false,
    };
  });
}

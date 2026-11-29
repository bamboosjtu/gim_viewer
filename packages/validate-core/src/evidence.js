function append(map, key, value) {
  const list = map.get(key) ?? [];
  list.push(value);
  map.set(key, list);
}
const bucket = (target, key) => JSON.stringify([target, key]);

export function evidenceIndex(snapshot) {
  const attributes = new Map(),
    geometries = new Map(),
    byOwner = new Map();
  const scopes = new Map(snapshot.scopeCoverage.map((s) => [s.scopeId, s]));
  for (const s of scopes.values())
    for (const id of s.entityIds ?? []) append(byOwner, id, s);
  for (const a of snapshot.attributes)
    for (const key of new Set(a.keys))
      append(attributes, bucket(a.entityId, key), a);
  for (const g of snapshot.representations)
    append(geometries, bucket(g.entityId, g.key), g);
  const refs = new Map(
    (snapshot.references ?? []).map((r) => [r.referenceId, r]),
  );
  return { attributes, geometries, byOwner, scopes, refs };
}
const ok = (s) =>
  s.readStatus === "complete" && s.parseStatus === "ok" && s.referencesComplete;
const physicalSection = (s, rule) =>
  s?.selector.section === rule.evidenceRequired.section ||
  (rule.check === "endpoints" && s?.selector.section?.startsWith("P/R:"));
const entityLevel = (rule) =>
  rule.targetLevel === "template" ? "type" : "instance";
function allowed(s, rule) {
  return (
    s &&
    rule.evidenceRequired.carriers.includes(s.carrier) &&
    (rule.dimension !== "attribute" ||
      s.carrier !== "IFC" ||
      s.selector.applicability === entityLevel(rule)) &&
    physicalSection(s, rule)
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
      ? (source.get(bucket(entity.id, rule.item)) ?? []).filter((a) =>
          a.keys.some((k) => k?.toLowerCase() === rule.key.toLowerCase()),
        )
      : [];

  const owned = index.byOwner.get(entity.id) ?? [];
  const scopes = owned.filter((s) => allowed(s, rule));
  const relevant = [...new Set([...input, ...labelMatches])].filter((f) =>
    allowed(index.scopes.get(f.scopeId), rule),
  );
  const blockers = owned.filter((s) => blocksRequirement(index, s, rule));
  const dependencies = [...new Set([...scopes, ...blockers])];
  const referenceIds = [
    ...new Set(
      blockers
        .flatMap((s) => s.referenceIds)
        .filter((id) => isBlockingRef(index.refs.get(id), rule)),
    ),
  ].sort();
  const closed = scopes.length > 0 && !blockers.length && scopes.every(ok);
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
  const values = new Set(relevant.map((a) => a.normalizedValue ?? a.raw));
  const value = relevant[0].normalizedValue ?? relevant[0].raw;
  return [
    {
      state: values.size === 1 ? "found" : "ambiguous",
      value,
      complete: closed,
      scopes: dependencies,
      referenceIds,
      evidence: relevant.map((a) => ({
        locationId: a.locationId,
        key: a.keys.at(-1),
        raw: a.raw,
        unit: a.unit,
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
    evidence: [{ locationId: item.locationId }],
    recordAddress: item.recordAddress,
    raw: item.value,
  };
}

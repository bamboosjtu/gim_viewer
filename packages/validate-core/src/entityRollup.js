import { fingerprint } from "./identity.js";

export function entityKey(entity) {
  return fingerprint([
    entity.discipline,
    entity.entityTypeId ?? "unidentified",
    entity.level,
    entity.id,
  ]);
}

export function rollupEngineeringEntities(rows, project) {
  const targets = new Map(
    [...project.entities, ...(project.unidentifiedEntities ?? [])].map((e) => [
      e.id,
      e,
    ]),
  );
  const owners = new Map(),
    instances = new Map();
  for (const edge of project.relations) {
    if (edge.kind === "component-of") owners.set(edge.from, edge.to);
    if (edge.kind === "instance-of" && targets.has(edge.from)) {
      const list = instances.get(edge.to) ?? [];
      list.push(targets.get(edge.from));
      instances.set(edge.to, list);
    }
  }
  const groups = new Map(),
    unbound = [];
  const root = (target) => {
    const seen = new Set();
    while (target?.level === "component" && !seen.has(target.id)) {
      seen.add(target.id);
      target = targets.get(owners.get(target.id));
    }
    return target?.level === "instance" ? target : undefined;
  };
  function group(target) {
    const key = entityKey(target);
    const row = groups.get(key) ?? { entityKey: key, target, issues: [] };
    groups.set(key, row);
    return row;
  }
  for (const { target, issues } of rows) {
    if (target.level === "instance") group(target).issues.push(...issues);
    else
      for (const issue of issues) {
        const related =
          target.level === "template"
            ? matchingInstances(
                instances.get(target.id) ?? [],
                issue.relatedInstances,
              )
            : [target];
        const resolved = new Set(related.map(root).filter(Boolean));
        if (!resolved.size) {
          unbound.push(unboundIssue(target, issue));
          continue;
        }
        for (const t of resolved) {
          const row = group(t);
          row.issues.push({
            ...issue,
            issueId: fingerprint([issue.issueId, row.entityKey]),
            subject: {
              id: target.id,
              name: target.name ?? null,
              entityTypeId: target.entityTypeId,
              level: target.level,
              sourceIds: target.sourceIds,
            },
          });
        }
      }
  }
  return { rows: [...groups.values()], unbound };
}

function matchingInstances(instances, scope) {
  if (!scope?.length) return instances;
  const want = new Set(scope.map((d) => d.id));
  return instances.filter(
    (e) => want.has(e.id) || e.devices?.some((d) => want.has(d.id)),
  );
}
function unboundIssue(target, issue) {
  return {
    diagnosticId: issue.issueId,
    code: "unbound-" + issue.failureKind.toLowerCase(),
    message: (target.name ?? "未绑定模板") + " · " + issue.message,
    severity: "warning",
    scopeIds: issue.scopeIds,
    locationIds: issue.evidence.map((e) => e.locationId),
    referenceIds: issue.referenceIds,
    subject: target.sourceIds,
  };
}

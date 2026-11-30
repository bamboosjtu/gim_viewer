import { canonical } from "./identity.js";

function resolveField(facts, key, fallback, origin) {
  const declared = facts
    .filter((f) => f[key] !== undefined)
    .map((f) => ({ value: f[key], origin: f.origin ?? "object" }));
  if (!declared.length)
    return {
      value: fallback ?? "unknown",
      origin: fallback == null ? "unknown" : origin,
    };
  const values = [...new Set(declared.map((f) => f.value))].sort();
  if (values.length !== 1)
    return { value: "conflict", candidates: values, origin: "object" };
  return {
    value: values[0],
    origin: [...new Set(declared.map((f) => f.origin))].sort().join("+"),
  };
}

export function contextIndex(project, profile) {
  const byId = new Map();
  for (const fact of [
    ...(project.context.objectContexts ?? []),
    ...(profile?.objectContexts ?? []),
  ]) {
    const id = fact.targetId ?? fact.sourceId;
    const list = byId.get(id) ?? [];
    list.push(fact);
    byId.set(id, list);
  }
  return (entity, instanceId) => {
    const ids = new Set(
      [entity.id, ...entity.sourceIds, instanceId].filter(Boolean),
    );
    const facts = [...ids].flatMap((id) => byId.get(id) ?? []);
    const defaults = project.context.defaults ?? project.context;
    const conditions = {},
      conditionFacts = facts.map((f) => ({
        ...f.conditions,
        origin: f.origin,
      }));
    for (const key of new Set(
      conditionFacts.flatMap((f) =>
        Object.keys(f).filter((k) => k !== "origin"),
      ),
    )) {
      conditions[key] = resolveField(conditionFacts, key, undefined, "object");
    }
    // A CLI design review uses one selected standard depth for every entity.
    // Object declarations still supply conditional facts such as DC equipment.
    const designStage = project.context.designStage;
    return {
      discipline: { value: entity.discipline, origin: "source" },
      stage: designStage
        ? { value: designStage, origin: "design-stage" }
        : resolveField(facts, "stage", defaults.stage, "project-default"),
      modelType: designStage
        ? {
            value: designStage === "preliminary" ? "generic" : "product",
            origin: "design-stage",
          }
        : resolveField(
            facts,
            "modelType",
            defaults.modelType,
            "project-default",
          ),
      conditions: canonical(conditions),
      deliveryProfileId: profile?.id ?? null,
    };
  };
}

export function contextValues(context) {
  const field = (f) =>
    f.value === "conflict" ? { conflict: f.candidates } : f.value;
  return {
    discipline: field(context.discipline),
    stage: field(context.stage),
    modelType: field(context.modelType),
    conditions: Object.fromEntries(
      Object.entries(context.conditions).map(([k, v]) => [k, field(v)]),
    ),
  };
}

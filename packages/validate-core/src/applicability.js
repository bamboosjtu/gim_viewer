export function applicability(rule, context, profile) {
  const { stages, modelTypes, deliveryItem, conditions } = rule.applicability;
  if (profile?.excludedItems.includes(deliveryItem)) return "NOT_APPLICABLE";
  if (profile && !profile.includedItems.includes(deliveryItem))
    return "NOT_APPLICABLE";
  const dimensions = [
    [stages, context.stage, ["preliminary", "construction", "as-built"]],
    [modelTypes, context.modelType, ["generic", "product", "assembly"]],
  ];
  let unknown = !profile;
  for (const [allowed, value, domain] of dimensions) {
    if (value == null || value === "unknown" || value === "conflict") {
      if (domain.some((item) => !allowed.includes(item))) unknown = true;
    } else if (!allowed.includes(value)) {
      return "NOT_APPLICABLE";
    }
  }
  for (const condition of conditions) {
    const expected = !condition.startsWith("!");
    const key = expected ? condition : condition.slice(1);
    const value = context.conditions?.[key];
    if (typeof value !== "boolean") unknown = true;
    else if (value !== expected) return "NOT_APPLICABLE";
  }
  return unknown ? "NEEDS_REVIEW" : "APPLICABLE";
}

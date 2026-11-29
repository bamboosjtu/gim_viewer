import { createHash } from "node:crypto";

export function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.keys(value)
      .sort()
      .map((key) => [key, canonical(value[key])]),
  );
}

export function fingerprint(value) {
  return createHash("sha256")
    .update(JSON.stringify(canonical(value)))
    .digest("hex");
}

export function resultIdentity(
  environment,
  rule,
  target,
  contextKey,
  recordAddress,
) {
  return fingerprint([
    environment,
    rule.ruleId,
    contextKey,
    rule.entityTypeId,
    target.level,
    target.id,
    rule.dimension,
    rule.item,
    recordAddress ?? null,
  ]);
}

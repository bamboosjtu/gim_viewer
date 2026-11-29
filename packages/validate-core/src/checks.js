const decimal = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i;

function fieldPresent(value) {
  return typeof value === "string" && value.trim().length > 0;
}

function finiteFloat(value) {
  return (
    fieldPresent(value) &&
    decimal.test(value.trim()) &&
    Number.isFinite(Number(value))
  );
}

function endpoints(counts, complete) {
  if (
    !Array.isArray(counts) ||
    counts.length !== 2 ||
    !counts.every((count) => Number.isSafeInteger(count) && count >= 0)
  )
    return "NEEDS_REVIEW";
  if (counts.some((count) => count > 1)) return "NEEDS_REVIEW";
  if (!complete) return "NEEDS_REVIEW";
  return counts.includes(0) ? "FAIL" : "PASS";
}

function sequentialPoints(value, complete) {
  if (!complete || !Array.isArray(value)) return "NEEDS_REVIEW";
  return value.length > 0 && value.every((id, i) => id === i) ? "PASS" : "FAIL";
}
function closedBoundary(edges, complete) {
  if (!complete || !Array.isArray(edges) || !edges.length)
    return "NEEDS_REVIEW";
  const degree = new Map(),
    seen = new Set();
  for (const [a, b] of edges) {
    if (!Number.isSafeInteger(a) || !Number.isSafeInteger(b) || a === b)
      return "NEEDS_REVIEW";
    const segment = JSON.stringify([Math.min(a, b), Math.max(a, b)]);
    if (seen.has(segment)) return "NEEDS_REVIEW";
    seen.add(segment);
    degree.set(a, (degree.get(a) ?? 0) + 1);
    degree.set(b, (degree.get(b) ?? 0) + 1);
  }
  if ([...degree.values()].some((v) => v === 1)) return "FAIL";
  return degree.size >= 3 && [...degree.values()].every((v) => v === 2)
    ? "PASS"
    : "NEEDS_REVIEW";
}
function stepDimensions(value, complete) {
  if (!complete || !Number.isSafeInteger(value?.count) || value.count < 1)
    return "NEEDS_REVIEW";
  const { count, dimensions } = value;
  return ["H", "B", "L"].every((prefix) => {
    const keys = Object.keys(dimensions).filter((k) =>
      new RegExp("^" + prefix + "[1-9][0-9]*$").test(k),
    );
    return (
      keys.length === count &&
      keys.every(
        (k) => Number(k.slice(1)) <= count && finiteFloat(dimensions[k]),
      )
    );
  })
    ? "PASS"
    : "FAIL";
}
export const checks = Object.freeze({
  integer: {
    dimension: "attribute",
    test: (v) =>
      typeof v === "string" &&
      /^[+-]?\d+$/.test(v.trim()) &&
      Number.isSafeInteger(Number(v))
        ? "PASS"
        : "FAIL",
  },
  pointSequence: { dimension: "geometry", test: sequentialPoints },
  closedBoundary: { dimension: "geometry", test: closedBoundary },
  stepDimensions: { dimension: "geometry", test: stepDimensions },
  present: {
    dimension: "attribute",
    test: (value) => (fieldPresent(value) ? "PASS" : "FAIL"),
  },
  float: {
    dimension: "attribute",
    test: (value) => (finiteFloat(value) ? "PASS" : "FAIL"),
  },
  representation: {
    dimension: "geometry",
    test: (value, complete) =>
      value === true
        ? "PASS"
        : value === false && complete
          ? "FAIL"
          : "NEEDS_REVIEW",
  },
  endpoints: { dimension: "geometry", test: endpoints },
  review: { dimension: "attribute", test: () => "NEEDS_REVIEW" },
});

export function evaluateObservation(rule, observation) {
  const checker = Object.hasOwn(checks, rule.check) && checks[rule.check];
  if (!checker || checker.dimension !== rule.dimension)
    throw new Error("Unavailable check for " + rule.ruleId);
  if (!observation || ["unavailable", "ambiguous"].includes(observation.state))
    return "NEEDS_REVIEW";
  if (rule.reviewStatus === "review-required") return "NEEDS_REVIEW";
  const blank =
    observation.state === "found" &&
    typeof observation.value === "string" &&
    !observation.value.trim();
  if (observation.state === "missing" || blank) {
    if (!observation.complete) return "NEEDS_REVIEW";
    if (
      ["float", "integer", "endpoints"].includes(rule.check) ||
      rule.requirement === "optional"
    )
      return "NOT_APPLICABLE";
    return rule.requirement === "recommended" ? "NEEDS_REVIEW" : "FAIL";
  }
  if (observation.state !== "found") return "NEEDS_REVIEW";
  return checker.test(observation.value, observation.complete);
}

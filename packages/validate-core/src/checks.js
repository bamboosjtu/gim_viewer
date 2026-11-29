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

export const checks = Object.freeze({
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
      ["float", "endpoints"].includes(rule.check) ||
      rule.requirement === "optional"
    )
      return "NOT_APPLICABLE";
    return rule.requirement === "recommended" ? "NEEDS_REVIEW" : "FAIL";
  }
  if (observation.state !== "found") return "NEEDS_REVIEW";
  return checker.test(observation.value, observation.complete);
}

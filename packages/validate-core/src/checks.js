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

function integer(value) {
  return (
    fieldPresent(value) &&
    /^[+-]?\d+$/.test(value.trim()) &&
    Number.isSafeInteger(Number(value))
  );
}

function diameterRange(value, allowZero) {
  if (!fieldPresent(value)) return "FAIL";
  if (allowZero && finiteFloat(value) && Number(value) === 0) return "PASS";
  const range = value.trim().split(/\s*-\s*/);
  return range.length === 2 &&
    range.every(finiteFloat) &&
    Number(range[0]) > 0 &&
    Number(range[0]) <= Number(range[1])
    ? "PASS"
    : "FAIL";
}

function wirePointLayout(value) {
  if (!fieldPresent(value)) return false;
  let previous;
  return value.split(/[；;]/).every((record) => {
    const [ordinal, ...coordinates] = record
      .split(/[,，]/)
      .map((part) => part.trim());
    const number = Number(ordinal);
    if (
      !/^\d+$/.test(ordinal) ||
      !Number.isSafeInteger(number) ||
      (previous !== undefined && number !== previous + 1) ||
      coordinates.length !== 3 ||
      !coordinates.every(finiteFloat)
    )
      return false;
    previous = number;
    return true;
  });
}

function attributeValue(value, _complete, { valueContract }, observation) {
  if (valueContract.constraint === "pole-number")
    return integer(value) && Number(value) >= 1 && Number(value) <= 4
      ? "PASS"
      : "FAIL";
  if (valueContract.scalar === "wire-point-layout")
    return wirePointLayout(value) ? "PASS" : "FAIL";
  if (valueContract.constraint === "disc-insulator-material")
    return integer(value) && [1, 2, 3].includes(Number(value))
      ? "PASS"
      : "FAIL";
  if (valueContract.constraint === "minimum-maximum") {
    const limits = typeof value === "string" ? value.split(/[,，]/) : [];
    return limits.length === 2 &&
      limits.every(finiteFloat) &&
      Number(limits[0]) <= Number(limits[1])
      ? "PASS"
      : "FAIL";
  }
  if (valueContract.constraint === "yes-no")
    return ["是", "否"].includes(value?.trim?.()) ? "PASS" : "FAIL";
  if (valueContract.constraint === "roof-type")
    return ["1", "2"].includes(value?.trim?.()) ? "PASS" : "FAIL";
  // Deferred manufacturer values and upper/lower limits do not supply a scalar.
  if (
    valueContract.scalar !== "text" &&
    typeof value === "string" &&
    /^(?:制造厂提供|厂家提供|[<>≤≥＜＞]\s*[+-]?\d+(?:\.\d+)?)$/.test(
      value.trim(),
    )
  )
    return "NEEDS_REVIEW";
  if (
    valueContract.scalar === "text" &&
    observation.rawTypes?.some(
      (type) =>
        !/^(?:IFC(?:LABEL|TEXT|IDENTIFIER|URIREFERENCE)|IFCPROPERTYSINGLEVALUE)$/.test(
          type,
        ),
    )
  )
    return "FAIL";
  const check = valueContract.scalar.startsWith("float")
    ? finiteFloat
    : valueContract.scalar.startsWith("integer")
      ? integer
      : fieldPresent;
  if (valueContract.constraint === "hgis-rated-current") {
    const values = typeof value === "string" ? value.split(/[/／]/) : [];
    if (!values.length || !values.every(finiteFloat)) return "FAIL";
    return values.length <= 2 ? "PASS" : "NEEDS_REVIEW";
  }
  if (valueContract.scalar.endsWith("-list")) {
    return typeof value === "string" && value.split(/[,，]/).every(check)
      ? "PASS"
      : "FAIL";
  }
  if (valueContract.scalar === "float-dimensions") {
    const axes = typeof value === "string" ? value.split(/[×xX]/) : [];
    return axes.length === valueContract.axes && axes.every(check)
      ? "PASS"
      : "FAIL";
  }
  if (valueContract.scalar.startsWith("diameter-range"))
    return diameterRange(
      value,
      valueContract.scalar === "diameter-range-or-zero",
    );
  return check(value) ? "PASS" : "FAIL";
}

function endpoints(counts, complete) {
  if (Array.isArray(counts?.invalidEndpoints)) return "FAIL";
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
  attributeValue: { dimension: "attribute", test: attributeValue },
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

function evaluatePolarity(rule, observation, dcEquipment) {
  if (typeof dcEquipment !== "boolean") return "NEEDS_REVIEW";
  const { state, value, complete } = observation;
  if (
    state === "missing" ||
    (state === "found" && typeof value === "string" && !value.trim())
  )
    return complete && !dcEquipment ? "PASS" : "NEEDS_REVIEW";
  if (state !== "found") return "NEEDS_REVIEW";
  if (
    !dcEquipment ||
    typeof value !== "string" ||
    !["+", "-", "0"].includes(value.trim())
  )
    return "FAIL";
  return attributeValue(value, complete, rule, observation);
}

export function evaluateObservation(rule, observation, conditions = {}) {
  const checker = Object.hasOwn(checks, rule.check) && checks[rule.check];
  if (!checker || checker.dimension !== rule.dimension)
    throw new Error("Unavailable check for " + rule.ruleId);
  if (!observation || ["unavailable", "ambiguous"].includes(observation.state))
    return "NEEDS_REVIEW";
  if (rule.reviewStatus === "review-required") return "NEEDS_REVIEW";
  if (rule.valueContract?.constraint === "equipment-polarity")
    return evaluatePolarity(rule, observation, conditions.dcEquipment);
  const blank =
    observation.state === "found" &&
    typeof observation.value === "string" &&
    (!observation.value.trim() ||
      (rule.check === "attributeValue" &&
        rule.valueContract.scalar !== "text" &&
        /^(?:\/|-|—|null)$/i.test(observation.value.trim())));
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
  return checker.test(
    observation.value,
    observation.complete,
    rule,
    observation,
  );
}

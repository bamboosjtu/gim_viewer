import coverage from "../catalog/v1/attribute-coverage.json" with { type: "json" };

const examples = new Map([
  ["text", ["示例", 42]],
  ["float", ["12.5", "1.2x"]],
  ["integer", ["2", "2.5"]],
  ["float-list", ["12.5, 3", "1.2, x"]],
  ["text-list", ["HPB300，HRB400", "HPB300, "]],
  ["integer-list", ["1, 2", "1, 2.5"]],
  ["yes-no", ["是", "未知"]],
  ["roof-type", ["1", "3"]],
  ["diameter-range", ["10.00-15.00", "15.00-10.00"]],
  ["diameter-range-or-zero", ["0", "15.00-10.00"]],
]);
const nonempty = (value) => ({ state: "found", value, complete: true });

function scalarRule(row) {
  const [
    sheet,
    number,
    discipline,
    entityTypeId,
    targetLevel,
    section,
    item,
    key,
    scalar,
    requirement,
    modelTypes,
    table,
    pdfPage,
    unit,
    marks,
    constraint,
    parentTypeId,
    conditions = [],
  ] = row;
  const axes =
    scalar === "float-dimensions" ? unit.split("×").length : undefined;
  const [valid, invalid] = axes
    ? [Array(axes).fill("1").join("×"), "1"]
    : examples.get(constraint || scalar);
  const sourceMarks = Object.fromEntries(
    [
      ["generic", "通用"],
      ["product", "产品"],
      ["frozen", "冻结"],
      ["required", "是否必填"],
    ].map(([key, label]) => [
      key,
      new RegExp("(?:^|；)" + label + "=([^；]+)").exec(marks)?.[1] ?? "无此列",
    ]),
  );
  return {
    ruleId: "attribute.v1/" + sheet + "/" + number,
    edition: "2023",
    discipline,
    entityTypeId,
    targetLevel,
    ...(parentTypeId ? { parentTypeId } : {}),
    dimension: "attribute",
    item,
    key,
    check: "attributeValue",
    valueContract: {
      scalar,
      unit,
      ...(axes ? { axes } : {}),
      ...(constraint ? { constraint } : {}),
    },
    requirement,
    expected:
      item +
      (requirement === "required"
        ? "应填写并符合字段类型"
        : "填写时应符合字段类型") +
      (constraint === "yes-no"
        ? "（是／否）"
        : constraint === "roof-type"
          ? "（1／2）"
          : ""),
    sourceMarks: { ...sourceMarks, component: "无此列" },
    applicability: {
      stages: ["preliminary", "construction", "as-built"],
      modelTypes,
      deliveryItem: discipline + ".equipment",
      conditions,
    },
    evidenceRequired: {
      section,
      carriers: discipline === "line" ? ["FAM"] : ["FAM", "IFC"],
      fact: "attributeValue",
    },
    sourceRef: {
      standard: "Q/GDW 11810." + (discipline === "line" ? "2" : "1") + "—2023",
      table,
      workbook: "GIM实体属性细度表.xlsx",
      sheet,
      row: number,
      pdfPage,
    },
    reviewStatus: conditions.length ? "conditional" : "verified",
    reviewNote:
      "本断言核对存在性与标量类型或登记的枚举。原始单位、组合关系与设计条件随出处另行复核。",
    examples: [
      {
        observation: nonempty(valid),
        expected: "PASS",
        ...exampleContext(conditions, true),
      },
      {
        observation: nonempty(invalid),
        expected: "FAIL",
        ...exampleContext(conditions, true),
      },
      {
        observation: { state: "missing", complete: true },
        ...exampleContext(conditions, true),
        expected:
          requirement === "required"
            ? "FAIL"
            : requirement === "recommended"
              ? "NEEDS_REVIEW"
              : "NOT_APPLICABLE",
      },
      ...(conditions.length
        ? [
            { observation: nonempty(valid), expected: "NEEDS_REVIEW" },
            {
              observation: nonempty(valid),
              expected: "NOT_APPLICABLE",
              ...exampleContext(conditions, false),
            },
          ]
        : []),
    ],
  };
}

function exampleContext(conditions, value) {
  return conditions.length
    ? {
        context: {
          conditions: Object.fromEntries(conditions.map((key) => [key, value])),
        },
      }
    : {};
}

export const attributeRules = coverage.rows.map(scalarRule);

export function addAttributeTypes(base) {
  const known = new Map(
    base.map((row) => [row.id, { ...row, levels: [...row.levels] }]),
  );
  for (const rule of attributeRules) {
    const row = known.get(rule.entityTypeId) ?? {
      id: rule.entityTypeId,
      discipline: rule.discipline,
      levels: [],
    };
    if (!row.levels.includes(rule.targetLevel))
      row.levels.push(rule.targetLevel);
    known.set(row.id, row);
  }
  return [...known.values()];
}

const uncovered = new Map();
for (const [entityTypeId, sheet, row, reason, proof] of coverage.deferred) {
  const list = uncovered.get(entityTypeId) ?? [];
  list.push({
    sheet,
    row,
    reason,
    field: proof.field,
    sourceRef: proof.sourceRef,
    requiredEvidence: proof.requiredEvidence[0].detail,
  });
  uncovered.set(entityTypeId, list);
}
export function deferredAttributes(entityTypeIds) {
  return [...new Set(entityTypeIds)].sort().flatMap((entityTypeId) => {
    const requirements = uncovered.get(entityTypeId);
    return requirements
      ? [{ entityTypeId, count: requirements.length, example: requirements[0] }]
      : [];
  });
}

import coverage from "../catalog/v1/attribute-coverage.json" with { type: "json" };

const examples = new Map([
  ["text", ["示例", 42]],
  ["float", ["12.5", "1.2x"]],
  ["integer", ["2", "2.5"]],
  ["float-list", ["12.5, 3", "1.2, x"]],
  ["text-list", ["HPB300，HRB400", "HPB300, "]],
  ["integer-list", ["1, 2", "1, 2.5"]],
  ["yes-no", ["是", "未知"]],
  ["equipment-polarity", ["+", "A"]],
  ["hgis-rated-current", ["4000/5000", "4000/x"]],
  ["disc-insulator-material", ["2", "0"]],
  ["pole-number", ["4", "5"]],
  ["minimum-maximum", ["-10,40", "40,-10"]],
  ["wire-point-layout", ["0,0,1,2；1,2,3,4", "0,1,2,3;0,4,5,6"]],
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
    additionalTypes = [],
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
  const rule = {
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
  if (constraint === "equipment-polarity") {
    rule.reviewStatus = "conditional";
    rule.expected = "直流设备的极性宜填写 +、- 或 0，其他设备留空";
    rule.examples = polarityExamples(conditions);
  }
  if (constraint === "hgis-rated-current") {
    rule.expected =
      "HGIS 额定电流填写时可取单个数值，或按表 B.30 的示例用斜线分隔两个数值（A）";
    rule.reviewNote =
      "表 B.30 给出的示例为 4000/5000，其他组数需核对工程记录的表达约定。";
  }
  if (additionalTypes.length) {
    rule.bindings = additionalTypes.map((id) => ({
      entityTypeId: id,
      sourceRef: { sheet, row: number },
    }));
  }
  return rule;
}

function polarityExamples(conditions) {
  const installed = Object.fromEntries(conditions.map((key) => [key, true]));
  const missing = { state: "missing", complete: true };
  return [
    [true, nonempty("-"), "PASS"],
    [true, nonempty("A"), "FAIL"],
    [true, missing, "NEEDS_REVIEW"],
    [false, missing, "PASS"],
    [false, nonempty("+"), "FAIL"],
    [undefined, nonempty("0"), "NEEDS_REVIEW"],
  ].map(([dcEquipment, observation, expected]) => ({
    observation,
    expected,
    context: {
      conditions:
        dcEquipment === undefined ? installed : { ...installed, dcEquipment },
    },
  }));
}

function exampleContext(conditions, value) {
  return conditions.length
    ? {
        context: {
          conditions: Object.fromEntries(
            conditions.map((key) =>
              key.startsWith("!") ? [key.slice(1), !value] : [key, value],
            ),
          ),
        },
      }
    : {};
}

export const attributeRules = [
  ...coverage.rows.map(scalarRule),
  ...coverage.partialRows.map((row) => {
    const rule = scalarRule(row);
    return {
      ...rule,
      ruleId: rule.ruleId + "/layout",
      expected: "每个接线点含非负整数编号及三个有限坐标，编号逐点递增",
      reviewNote:
        "本断言检查记录格式与相邻编号。首编号依表 B.18 的说明及示例另行复核。",
    };
  }),
];

export function addAttributeTypes(base) {
  const known = new Map(
    base.map((row) => [row.id, { ...row, levels: [...row.levels] }]),
  );
  for (const rule of attributeRules) {
    for (const id of [
      rule.entityTypeId,
      ...(rule.bindings ?? []).map((binding) => binding.entityTypeId),
    ]) {
      const row = known.get(id) ?? {
        id,
        discipline: rule.discipline,
        levels: [],
      };
      if (!row.levels.includes(rule.targetLevel))
        row.levels.push(rule.targetLevel);
      known.set(row.id, row);
    }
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

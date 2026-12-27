import { corridorFeatureType } from "./corridorFeatureCodes.js";
/** CROSS classification uses its own FAM keys; values, DEV tags and MOD codes do not select a kind. */
export const CROSSING_LABELS = {
  powerline: "电力线",
  building: "房屋",
  tree: "树木",
  road: "公路",
  railway: "铁路",
  river: "河流",
  communication: "通信线（敷设方式未定）",
  unknown: "未分类跨越物",
} as const;
export type CrossingKind = keyof typeof CROSSING_LABELS;
export interface CrossingFamAttribute {
  key: string;
  label?: string | null;
  value?: string | null;
  source?: string;
  raw?: string | null;
}
export interface CrossingDetail {
  label: string;
  key: string;
  value: string;
  source?: string;
}
export interface CrossingClassification {
  kind: CrossingKind;
  label: string;
  status: "identified" | "unknown" | "conflict";
  installation?: "unknown" | "underground";
  feature?: { code: string; source: string; label?: string; conflict: boolean };
  matchedKinds: CrossingKind[];
  evidence: CrossingFamAttribute[];
  name?: string;
  details: CrossingDetail[];
}
const normalize = (key: string) => key.trim().toUpperCase();
const aliases = (a: CrossingFamAttribute) => [
  normalize(a.key),
  normalize(a.label ?? ""),
];
const matches = (a: CrossingFamAttribute, keys: readonly string[]) =>
  aliases(a).some((k) => keys.includes(k));
const distinctiveKeys: Partial<Record<CrossingKind, readonly string[]>> = {
  powerline: [
    "电压等级",
    "VOLTAGE",
    "MAXTEMPERATUREKVALUE",
    "MINTEMPERATUREKVALUE",
    "AVERAGETEMPERATUREKVALUE",
    "WINDKVALUE",
    "高温K值",
    "低温K值",
    "年平K值",
    "大风K值",
  ],
  building: [
    "房屋高度",
    "屋顶类型",
    "房屋种类",
    "房屋面积",
    "附院面积",
    "附房面积",
    "ROOFTYPE",
    "HOUSETYPE",
    "HOUSEAREA",
    "ATTACHEDHOUSEAREA",
    "ATTACHEDYARDAREA",
    "FLOOR",
  ],
  tree: ["树高", "树木种类", "密度", "TREETYPE", "DENSITY"],
  road: ["公路等级", "公路名称", "车道数", "路宽"],
  railway: ["铁路等级", "铁路名称", "接触网高", "路基宽"],
  river: [
    "水位高",
    "是否通航",
    "桅杆高",
    "100年洪水位",
    "5年洪水位",
    "WATERLEVEL",
    "BOART",
    "CENTURYWATERLEVEL",
    "5YEARWATERLEVEL",
    "50YEARWATERLEVELBOART",
  ],
};
const detailKeys: Partial<Record<CrossingKind, [string, string[]][]>> = {
  powerline: [["电压等级", ["电压等级", "VOLTAGE"]]],
  building: [
    ["房屋高度", ["房屋高度", "HIGH"]],
    ["屋顶类型", ["屋顶类型", "ROOFTYPE"]],
    ["层数", ["层数", "FLOOR"]],
    ["房屋种类", ["房屋种类", "HOUSETYPE"]],
  ],
  tree: [
    ["树木种类", ["树木种类", "TREETYPE"]],
    ["树高", ["树高", "HIGH"]],
    ["密度", ["密度", "DENSITY"]],
  ],
  road: [
    ["公路等级", ["公路等级", "GRADE"]],
    ["车道数", ["车道数"]],
    ["路宽", ["路宽", "WIDE"]],
  ],
  railway: [
    ["铁路等级", ["铁路等级"]],
    ["接触网高", ["接触网高"]],
    ["路基宽", ["路基宽", "WIDE"]],
  ],
  river: [
    ["是否通航", ["是否通航", "BOART"]],
    ["宽度", ["宽度", "WIDE"]],
    ["水位高", ["水位高", "WATERLEVEL"]],
  ],
  communication: [["等级", ["等级", "GRADE"]]],
};

export function classifyCrossing(
  attributes: readonly CrossingFamAttribute[],
): CrossingClassification {
  const groups = familyGroups(attributes);
  const matched = new Map<CrossingKind, CrossingFamAttribute[]>();
  for (const rows of groups.values()) {
    for (const [kind, keys] of Object.entries(distinctiveKeys)) {
      let hits = rows.filter((a) => matches(a, keys));
      // With no display labels, GRADE/NAME/WIDE together distinguish the registered road family.
      if (
        kind === "road" &&
        !hits.length &&
        ["GRADE", "NAME", "WIDE"].every((key) =>
          rows.some((a) => normalize(a.key) === key),
        )
      )
        hits = rows.filter((a) =>
          ["GRADE", "NAME", "WIDE"].includes(normalize(a.key)),
        );
      if (hits.length)
        matched.set(kind as CrossingKind, [
          ...(matched.get(kind as CrossingKind) ?? []),
          ...hits,
        ]);
    }
    // GRADE alone also belongs to roads. Only the exact two-field family with the generic Chinese
    // "等级" label is evidence for the communication family. The installation requires independent evidence.
    const cable =
      rows.every((a) => matches(a, ["等级", "GRADE", "权属", "OWNERSHIP"])) &&
      rows.some((a) => normalize(a.label ?? a.key) === "等级") &&
      rows.some((a) => matches(a, ["权属", "OWNERSHIP"]));
    if (cable)
      matched.set("communication", [
        ...(matched.get("communication") ?? []),
        ...rows,
      ]);
  }
  const matchedKinds = [...matched.keys()];
  const status =
    matchedKinds.length === 1
      ? "identified"
      : matchedKinds.length
        ? "conflict"
        : "unknown";
  const kind = status === "identified" ? matchedKinds[0] : "unknown";
  const result: CrossingClassification = {
    kind,
    label: status === "conflict" ? "类型冲突" : CROSSING_LABELS[kind],
    status,
    ...(kind === "communication" ? { installation: "unknown" as const } : {}),
    matchedKinds,
    evidence: [...matched.values()].flat(),
    details: [],
  };

  if (status !== "identified") return result;
  const sources = new Set(result.evidence.map((a) => a.source ?? ""));
  const rows = attributes.filter((a) => sources.has(a.source ?? ""));
  const names = [
    ...new Set(
      rows
        .filter((a) =>
          matches(a, ["NAME", "CROSSNAME", "名称", "公路名称", "铁路名称"]),
        )
        .map((a) => a.value?.trim())
        .filter(
          (v): v is string =>
            !!v && !/^(?:-|\$|NULL\d*|其它|其他|&其他|无|未命名)$/i.test(v),
        ),
    ),
  ];
  if (names.length === 1) result.name = names[0];
  for (const [label, keys] of [
    ...(detailKeys[kind] ?? []),
    ["权属", ["权属", "OWNERSHIP"]] as [string, string[]],
  ]) {
    const fields = rows.filter((a) => matches(a, keys));
    if (!fields.length) continue;
    const values = [...new Set(fields.map((a) => a.value?.trim() ?? ""))];
    result.details.push({
      label,
      key: fields[0].key,
      value: values.join(" / "),
      source: fields[0].source,
    });
  }
  if (
    kind === "powerline" &&
    !result.details.some((a) => a.label === "电压等级" && a.value) &&
    result.name
  ) {
    const voltage = result.name.match(
      /(?:^|[^\d.])(\d+(?:\.\d+)?\s*(?:kV|V))\b/i,
    )?.[1];
    if (voltage)
      result.details.push({
        label: "电压（名称）",
        key: "NAME",
        value: voltage,
        source: rows.find((a) => a.value?.trim() === result.name)?.source,
      });
  }
  return result;
}

const annexNames = {
  railway: "铁路",
  building: "房屋",
  road: "等级公路",
  tree: "树木/林木区",
  river: "河流",
  powerline: "与线路相交的架空输电线路",
  communication: "通信线、地下通信线",
} as const;
export function crossingTypeId(
  c: Pick<CrossingClassification, "kind" | "status">,
) {
  return c.status === "identified" && c.kind !== "unknown"
    ? "line:annex:" + annexNames[c.kind]
    : null;
}

/** Only a uniquely bound geographic MOD can refine the installation.
 * The property classification is retained even when feature evidence conflicts. */
export function withCrossingCode(
  c: CrossingClassification,
  code: string,
  source: string,
): CrossingClassification {
  const label = corridorFeatureType(code);
  const family: Record<string, string> = {
    "41": "communication",
    "42": "communication",
    "523": "communication",
    "85": "road",
    "65": "pipeline",
    "66": "pipeline",
    "201": "building",
    "1019": "tree",
    "191": "river",
  };
  const conflict =
    c.status === "conflict" ||
    !!(c.status === "identified" && family[code] && family[code] !== c.kind);
  const underground = c.kind === "communication" && code === "523" && !conflict;
  return {
    ...c,
    feature: { code, source, label, conflict },
    ...(underground
      ? { installation: "underground" as const, label: "地下通信线" }
      : {}),
    ...(c.kind === "unknown" && label && !conflict
      ? { label: label + "（仅代码）" }
      : {}),
  };
}

function familyGroups(attributes: readonly CrossingFamAttribute[]) {
  // Do not combine two incomplete FAMs into a fabricated signature. Duplicate sources remain evidence.
  const groups = new Map<string, CrossingFamAttribute[]>();
  for (const a of attributes) {
    // Blank values remain attributes. Only a complete physical section header is metadata.
    if (
      /^\[[^\]\r\n]+\]$/.test((a.raw ?? a.key).trim()) &&
      !a.label &&
      !a.value
    )
      continue;
    const bucket = groups.get(a.source ?? "") ?? [];
    bucket.push(a);
    groups.set(a.source ?? "", bucket);
  }
  return groups;
}

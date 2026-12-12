import table from "./stationPalette.json";

export type StationColorMode = "standard" | "original";
export interface StationPaint {
  hex: number;
  opacity: number;
}
interface Rule {
  models: string[];
  patterns?: string[];
  ral?: string;
  opacity?: number;
  variants?: Record<string, string | undefined>;
  byPhase?: Record<string, string | undefined>;
  bySystem?: Record<string, string | undefined>;
  use?: string;
}
const rules = new Map<string, Rule>();
const patterns: [RegExp, Rule][] = [];
const normalize = (s: string) =>
  s
    .trim()
    .toUpperCase()
    .replace(/\|MOD$/, "")
    .trim();
for (const rule of table.rules)
  for (const model of rule.models) rules.set(normalize(model), rule);
const paints = new Map<string, StationPaint>();
for (const rule of table.rules as Rule[]) {
  for (const pattern of rule.patterns ?? [])
    patterns.push([new RegExp(pattern, "i"), rule]);
  for (const ral of [
    rule.ral,
    ...Object.values(rule.byPhase ?? {}),
    ...Object.values(rule.bySystem ?? {}),
    ...Object.values(rule.variants ?? {}),
  ]) {
    if (!ral) continue;
    const [r, g, b] = (table.ral as Record<string, number[]>)[ral];
    const opacity = rule.opacity ?? 1;
    paints.set(ral + "/" + opacity, { hex: (r << 16) | (g << 8) | b, opacity });
  }
}

const phaseLabel = /^([ABCN])相[\s_-]*(.+)$|^(.+?)[\s_-]*([ABCN])相$/;
function labelName(text: string) {
  return normalize(text)
    .replace(/(?:[-_#]\d+|\d+#)$/, "")
    .trim();
}
function phaseKey(text: string, rule: Rule) {
  const key = labelName(text);
  const phase = phaseLabel.exec(key);
  if (phase && rules.get(phase[2] ?? phase[3]) === rule)
    return phase[1] ?? phase[4];
  const decorated = /^(.+?)[（(]([ABCN])相?[)）]$/.exec(key);
  if (decorated && rules.get(decorated[1]) === rule) return decorated[2];
  return key.replace(/相$/, "");
}

function ralFor(rule: Rule, evidence: readonly string[]) {
  const choices = rule.byPhase ?? rule.bySystem ?? rule.variants;
  if (!choices) return rule.ral;
  const matches = new Set<string>();
  for (const text of evidence) {
    const ral = choices[rule.byPhase ? phaseKey(text, rule) : normalize(text)];
    if (ral) matches.add(ral);
  }
  return matches.size > 1
    ? undefined
    : (matches.values().next().value ?? rule.ral);
}

/** Prefer specific source labels. A material/project rule or an ambiguous phase is terminal. */
export function stationPaint(
  labels: readonly string[],
  qualifier = "",
  systemLabels?: () => readonly string[],
): StationPaint | undefined {
  for (const label of labels) {
    const name = labelName(label);
    const phase = phaseLabel.exec(name);
    const decorated = /^(.+?)[（(]([^()（）]+)[)）]$/.exec(name);
    const role = phase?.[2] ?? phase?.[3] ?? decorated?.[1] ?? name;
    const rule =
      rules.get(name) ??
      rules.get(role) ??
      patterns.find(([pattern]) => pattern.test(role))?.[1];
    if (!rule) continue;
    const evidence = [
      phase?.[1] ?? phase?.[4] ?? "",
      decorated?.[2] ?? "",
      qualifier,
      ...labels,
    ];
    if (rule.bySystem && systemLabels) evidence.push(...systemLabels());
    const ral = ralFor(rule, evidence);
    return ral ? paints.get(ral + "/" + (rule.opacity ?? 1)) : undefined;
  }
}

const preferenceKey = "gim-station-color-mode";
/** Unknown named children retain their material. Unnamed primitives can inherit the owning DEV's role. */
export function stationPartPaint(
  attrs: Readonly<Record<string, string>>,
  primitive: string,
) {
  const name = attrs.Name ?? attrs.NAME ?? attrs.SYMBOLNAME;
  const qualifier = attrs.Phase ?? attrs.PHASE ?? attrs.System ?? attrs.SYSTEM;
  return (
    stationPaint(name ? [name, primitive] : [primitive], qualifier) ??
    (name ? null : undefined)
  );
}
export function savedStationColorMode(): StationColorMode {
  try {
    return localStorage.getItem(preferenceKey) === "original"
      ? "original"
      : "standard";
  } catch {
    return "standard";
  }
}
export function saveStationColorMode(mode: StationColorMode) {
  localStorage.setItem(preferenceKey, mode);
}
// Each viewer/Worker owns one project at a time. A preference edit takes effect on the next open.
let activeMode: StationColorMode = "original";
export function beginStationColors(mode: StationColorMode) {
  activeMode = mode;
}
export function stationColorMode() {
  return activeMode;
}

// Only colour-bearing derivatives share this policy. Changing the table invalidates them.
const paletteFingerprint = Array.from(JSON.stringify(table))
  .reduce((h, c) => Math.imul(h ^ c.charCodeAt(0), 16777619) >>> 0, 2166136261)
  .toString(16);
export function stationPaletteCacheSuffix() {
  return activeMode === "standard"
    ? "+qgdw11810.1-2023-a1-phase-evidence-v1-" + paletteFingerprint
    : "";
}

export function paintChannels(paint: StationPaint) {
  return {
    r: paint.hex >>> 16,
    g: (paint.hex >>> 8) & 255,
    b: paint.hex & 255,
  };
}

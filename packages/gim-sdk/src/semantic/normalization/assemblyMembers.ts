import type {
  EngineeringEntity,
  ObjectEvidence,
  ObjectInterpretation,
} from "../types.js";
import { componentDefinition } from "../catalog/catalogLabels.js";

type Member = NonNullable<ObjectInterpretation["assembly"]>;
type Phase = NonNullable<Member["phase"]>;

// Specific accessories precede the names of their hosts. A local function is
// independent of the workbook class (e.g. a generic material switch in GIS).
const roles: [RegExp, string, string?][] = [
  [/密度继电器|密度表/, "密度继电器"],
  [/操[作动]机构|机构箱/, "操作机构箱"],
  [/汇控柜|智能控制柜/, "汇控柜"],
  [/接线端子板/, "接线端子板"],
  [/端子箱/, "端子箱", "M04"],
  [/计数器/, "计数器"],
  [/带电显示/, "带电显示器"],
  [/三相本体|本体外壳/, "本体"],
  [/套管及均压环/, "套管本体"],
  [/套管/, "套管"],
  [/快速接地开关/, "快速接地开关", "E07"],
  [/接地开关|接地刀闸/, "接地开关", "E07"],
  [/隔离开关|刀闸|^GW\d/i, "隔离开关", "E07"],
  [/断路器/, "断路器", "E06"],
  [/不平衡.*互感器/, "不平衡电流互感器", "E03"],
  [/电流互感器/, "电流互感器", "E03"],
  [/电压互感器/, "电压互感器", "E04"],
  [/放电线圈/, "放电线圈"],
  [/避雷器/, "避雷器", "E14"],
  [/电抗器|^CKDK/i, "电抗器", "E02"],
  [/支柱绝缘子/, "支柱绝缘子", "E15"],
  [/电容器架|电容器框架/, "电容器架"],
  [/绝缘框架/, "绝缘框架"],
  [/电容器单元|单台电容器|^BAM|^电容器(?:\d|$)/i, "电容器单元"],
  [/网栏|围栏/, "网栏"],
  [/母线|母管/, "母线", "M01"],
  [/土建接口/, "土建接口"],
  [/支架|底座/, "安装支架"],
  [/法兰/, "法兰"],
  [/电缆终端/, "电缆终端", "M07"],
  [/电容器组/, "电容器组"],
];

function localRole(name: string) {
  return roles.find(([pattern]) => pattern.test(name));
}

export function ownPhase(
  row: ObjectEvidence,
): Pick<Member, "phase" | "phaseBasis"> {
  for (const fields of [row.phaseLabels, row.assemblyPhases]) {
    for (const field of fields ?? []) {
      const value = field.value.trim().toUpperCase().replace(/相$/, "");
      if (/^(A|B|C|ABC)$/.test(value))
        return { phase: value as Phase, phaseBasis: "field" };
    }
  }
  for (const name of [row.name, ...row.designations.map((d) => d.value)]) {
    if (/三相|ABC相/i.test(name)) return { phase: "ABC", phaseBasis: "name" };
    const match = /(?:^|[^a-z])([abc])相|[0-9]([abc])$/i.exec(name.trim());
    if (match)
      return {
        phase: (match[1] || match[2]).toUpperCase() as Phase,
        phaseBasis: "name",
      };
  }
  return {};
}

function identify(
  row: ObjectEvidence,
  m: ObjectInterpretation,
  family: string,
  root: boolean,
): Member {
  const comp =
    m.componentType?.status === "confirmed" && componentDefinition(m);
  const specific = m.standardClass;
  const own =
    localRole(row.name) ?? localRole(row.designations[0]?.value ?? "");
  const phase = ownPhase(row);
  if (comp && !["devices", "body"].includes(comp.id))
    return { role: comp.label, roleBasis: "type", ...phase };
  if (root)
    return {
      role: specific?.label || family,
      roleBasis: specific?.status === "confirmed" ? "type" : "name",
      ...phase,
    };
  if (
    specific?.status === "confirmed" &&
    specific.kind === "equipment" &&
    !["E05", "E10"].includes(specific.category)
  )
    return { role: specific.label, roleBasis: "type", ...phase };
  if (own) return { role: own[1], roleBasis: "name", ...phase };
  const label = (comp && comp.label) || specific?.label;
  return label && label !== family
    ? { role: label, roleBasis: "type", ...phase }
    : { role: family + "部件", roleBasis: "context", ...phase };
}

// A model prefix on a separate F4 is not an assembly edge. Keep its own
// occurrence and give its local name precedence over a repeated group title.
function detachedHint(
  entity: EngineeringEntity,
  row: ObjectEvidence,
  member: Member,
) {
  const name = /(?:框架式电容器组|H?GIS|组合电器)[^_]*_(.+)$/i.exec(
    row.name,
  )?.[1];
  if (!name || entity.standardClass?.status === "confirmed") return;
  const role = localRole(name);
  if (!role) return;
  member.role = role[1];
  member.roleBasis = "name";
  entity.browseClass = {
    category: role[2] ?? entity.category,
    label: role[1],
    basis: "name",
  };
  entity.browseName =
    entity.name === row.name ? name : entity.name + " · " + name;
}

/** After ownership settles, visit only these sets. Walk parent-first once,
 * even for reversed input. A shared vessel remains a single occurrence. */
export function describeAssembly(
  entity: EngineeringEntity,
  raw: ReadonlyMap<string, ObjectEvidence>,
  meaning: ReadonlyMap<string, ObjectInterpretation>,
  owners: ReadonlyMap<string, string | null>,
) {
  const family = entity.category === "E05" ? "组合电器" : "框架式电容器组";
  if (
    entity.category === "E10" &&
    entity.standardClass?.id !== "equipment:framecapacitor" &&
    !/框架式电容|并联电容器组/.test(entity.name)
  )
    return;
  for (const id of entity.sourceIds) {
    let cursor: string | undefined = id;
    const chain: ObjectEvidence[] = [];
    while (
      cursor &&
      owners.get(cursor) === entity.id &&
      !meaning.get(cursor)!.assembly
    ) {
      const row: ObjectEvidence = raw.get(cursor)!;
      const m = meaning.get(cursor)!;
      const parent = row.assemblyParentId;
      m.assembly = identify(
        row,
        m,
        family,
        !parent || owners.get(parent) !== entity.id,
      );
      if (entity.sourceIds.length === 1) detachedHint(entity, row, m.assembly);
      chain.push(row);
      cursor = parent;
    }
    for (let i = chain.length - 1; i >= 0; i--) {
      const row = chain[i],
        parent = row.assemblyParentId;
      if (!parent || owners.get(parent) !== entity.id) continue;
      const own = meaning.get(row.sourceId)!.assembly!;
      const above = meaning.get(parent)!.assembly;
      if (!own.phase && above?.phase && above.phase !== "ABC") {
        own.phase = above.phase;
        own.phaseBasis = "parent";
        own.phaseSourceId = above.phaseSourceId ?? parent;
      }
    }
  }
}

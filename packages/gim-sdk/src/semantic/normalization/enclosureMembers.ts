import type {
  EngineeringEntity,
  ObjectEvidence,
  ObjectInterpretation,
} from "../types.js";
import { enclosureOf, type Enclosure } from "../enclosure.js";
import { componentDefinition } from "../catalog/catalogLabels.js";
import { ownPhase } from "./assemblyMembers.js";

type Member = NonNullable<ObjectInterpretation["assembly"]>;
const families = {
  switchgear: ["E12", "开关柜", "电气一次"],
  panel: ["E17", "二次屏柜", "电气二次"],
  cabin: ["E20", "预制舱体", "电气"],
} as const;
type Rule = [RegExp, string, string, Member["kind"]?];

// More specific functional terms precede generic devices and hardware.
// Discipline is a browsing property, never a spatial/ownership edge.
const functionsInCabinet: Rule[] = [
  [/土建接口|底座槽钢|预埋接口/, "土建接口", "土建", "interface"],
  [/安装轨|端子区/, "安装支架", "安装", "structure"],
  [/柜体|屏体|门扇|舱体外壳/, "柜体", "安装", "structure"],
  [/端子排|端子板/, "端子排", "接线", "part"],
  [/按钮|指示灯|连接片|压板|挡板/, "操作附件", "电气二次", "part"],
  [/防火墙/, "网络防火墙", "网络安全"],
  [/加密装置|安全监测|纵向加密|隔离装置/, "网络安全装置", "网络安全"],
  [/交换机/, "交换机", "通信"],
  [/路由器/, "路由器", "通信"],
  [/网关机|规约转换|远动装置/, "通信网关", "通信"],
  [/光纤|光配|光缆|ODF|DDF|VDF/i, "通信配线", "通信", "part"],
  [/时钟|对时/, "时钟装置", "通信"],
  [/智能终端/, "智能终端", "电气二次"],
  [/合并单元/, "合并单元", "电气二次"],
  [/保护测控/, "保护测控装置", "电气二次"],
  [/保护装置|继电保护|保护(?:\s*\d+)?$/, "保护装置", "电气二次"],
  [/测控|测量控制/, "测控装置", "电气二次"],
  [/采集单元|采集装置/, "采集单元", "电气二次"],
  [/电能表|电度表/, "电能表", "计量"],
  [/电压表|电流表|功率表/, "仪表", "计量"],
  [/电压切换|电压并列/, "电压切换与并列装置", "电气二次"],
  [/监控|监测|监视/, "监控装置", "电气二次"],
  [/空调|通风|风扇|风机|温控|除湿/, "温控与通风设备", "暖通"],
  [/烟感|温感|火灾|消防|灭火/, "消防设备", "消防"],
  [/照明|灯具|插座/, "照明与插座", "照明"],
  [/电源模块|逆变|整流|充电模块/, "电源模块", "站用电源"],
  [/空开|空气开关|微型断路器/, "小型断路器", "配电"],
  [/断路器/, "断路器", "电气一次"],
  [/隔离开关|隔离刀闸/, "隔离开关", "电气一次"],
  [/接地开关/, "接地开关", "电气一次"],
  [/电流互感器/, "电流互感器", "电气一次"],
  [/电压互感器/, "电压互感器", "电气一次"],
  [/馈[线出]|进线开关|输入开关|输出开关/, "进出线开关", "配电"],
  [/母排|母线筒|铜排/, "母排", "电气一次", "part"],
];

function localRole(row: ObjectEvidence) {
  const match = (label: string) =>
    functionsInCabinet.find(([re]) => re.test(label));
  const own = match(row.name);
  if (own) return own;
  for (const p of row.assemblyLabels ?? []) {
    const label = match(p.value);
    if (label) return label;
  }
  return undefined;
}

function describeMember(
  row: ObjectEvidence,
  m: ObjectInterpretation,
  family: Enclosure,
): Member {
  const id = m.componentType?.id;
  if (id === "civil_interface")
    return {
      role: "土建接口",
      kind: "interface",
      discipline: "土建",
      roleBasis: "type",
    };
  if (id === "cabinet")
    return {
      role: "柜体",
      kind: "structure",
      discipline: "安装",
      roleBasis: "type",
    };
  if (m.meaning === "container")
    return { role: "子装配", kind: "structure", roleBasis: "context" };
  const rule = localRole(row);
  if (rule)
    return {
      role: rule[1],
      discipline: rule[2],
      kind: rule[3] ?? "device",
      roleBasis: "name",
    };
  const device = id === "devices" || id === "devices_in_cubicle";
  const component = componentDefinition(m);
  const type = m.standardClass;
  const title = component?.label || type?.label;
  return {
    role: device ? "柜内装置" : title || families[family][1] + "部件",
    kind: device || type?.kind === "equipment" ? "device" : "part",
    discipline: type?.kind === "construction" ? "土建" : families[family][2],
    roleBasis: title ? "type" : "context",
  };
}

function describeRoot(
  e: EngineeringEntity,
  row: ObjectEvidence,
  family: Enclosure,
): Member {
  const [category, label, discipline] = families[family];
  const typed =
    e.standardClass?.status === "confirmed" &&
    e.standardClass.category === category;
  if (!typed)
    e.browseClass = {
      category,
      label,
      basis: row.traits.enclosure ? "type" : "name",
    };
  const designation = row.designations.find(
    (p) => !/^(?:\d+|其他|备用|通用开关柜|屏柜)$/.test(p.value.trim()),
  );
  if (
    designation &&
    (family === "cabin" || /^(?:\d+|屏柜|开关柜|二次屏柜)$/.test(e.name))
  )
    e.browseName = designation.value;
  if (family === "cabin" && !designation && !/舱/.test(e.name))
    e.browseName = label + " · " + e.name.split(":")[0];
  return {
    role: typed ? e.standardClass!.label : label,
    kind: "enclosure",
    discipline,
    roleBasis: typed ? "type" : "name",
  };
}

export function describeEnclosure(
  entity: EngineeringEntity,
  raw: ReadonlyMap<string, ObjectEvidence>,
  meaning: ReadonlyMap<string, ObjectInterpretation>,
  owners: ReadonlyMap<string, string | null>,
) {
  if (!["E12", "E17", "E20", "U-OBJECT", "M05"].includes(entity.category))
    return;
  const root = entity.sourceIds.find((id) => {
    const parent = raw.get(id)?.assemblyParentId;
    return !parent || owners.get(parent) !== entity.id;
  });
  if (!root) return;
  const row = raw.get(root)!;
  const family = enclosureOf(row, entity);
  if (!family) return;
  for (const id of entity.sourceIds) {
    const m = meaning.get(id)!,
      source = raw.get(id)!;
    const member =
      id === root
        ? describeRoot(entity, row, family)
        : describeMember(source, m, family);
    m.assembly = { ...member, ...ownPhase(source) };
  }
}

import type { BrowseClass, EngineeringEntity } from "./types.js";
import { categoryLabel } from "./catalog/catalogLabels.js";

// The same label can receive support from independent sources. Weights are
// ordinal preferences for browsing, not calibrated probabilities.
type Choice = [RegExp, string, string];
const terms: Choice[] = [
  [
    /主变(?:压器)?基础|变压器基础|设备基础|基础桩|桩基|独基|承台|地脚螺栓/,
    "C04",
    "设备基础",
  ],
  [/独立基础|条形基础|筏板基础|柱脚/, "C04", "基础"],
  [/沟盖板|沟道盖板/, "C06", "沟盖板"],
  [
    /雨水篦|铸铁篦|水篦子|地漏|污水池|检查井|方形构筑物(?:井|垫层|顶板|底壁)/,
    "C06",
    "排水设施",
  ],
  [/防火隔板|防火堵料|防火包/, "M08", "防火封堵"],
  [/支架侧架|夹层支架|电缆支架|桥架支架/, "C03", "支架构件"],
  [/地梁|圈梁|框架梁/, "C02", "梁"],
  [/型柱|柱头|框架柱/, "C02", "柱"],
  [/普通墙|砌块墙|隔墙/, "C02", "墙体"],
  [/钢梯|爬梯|格栅|缀板|钢板|角钢|槽钢|圆钢|型钢/, "M09", "安装钢材"],
  [/接地网|接地线|接地极|接地扁钢/, "M06", "接地材料"],
  [/电缆沟|电缆井|集水坑/, "C06", "沟道与井坑"],
  [
    /道路|地坪|步道|铺装|挡土墙|围墙|站区大门|广场|地形|场地平整/,
    "C01",
    "场地设施",
  ],
  [/构架|构支架|设备支架/, "C03", "构支架"],
  [/烟雾|感烟|感温|火灾报警|探测器/, "E22", "火灾报警设备"],
  [
    /喷头|灭火|消火栓|雨淋阀|消防泵|消防器材|消防设施|消防黄砂/,
    "C06",
    "消防设施",
  ],
  [/暖气|散热器|空调|风机|采暖|通风|电暖器|换气扇/, "M10", "暖通设备"],
  [
    /水管|管道|排水|给水|弯头|三通|管件|阀门|\b(?:pipe|elbow|tee)\b/i,
    "M10",
    "管道及附件",
  ],
  [/灯具|投光灯|照明|插座|灯.{0,36}端子板/, "M05", "照明及动力"],
  [/电缆|线缆|桥架/, "M07", "电缆及其附件"],
  [/绝缘子串|[IV]串绝缘子/, "M02", "绝缘子串"],
  [/线夹|间隔棒|金具|naizhangxianjia/i, "M03", "金具"],
  [/导线|母线|软导体/, "M01", "导体"],
  [/中性点|消弧线圈|接地变/, "E09", "中性点成套设备"],
  [/智能柜|智能控制柜|保护柜|主变.*保护屏|监控主机屏/, "E17", "二次屏柜"],
  [/油池底板|油池侧壁|主变油池/, "C04", "油池"],
  [/主变.*防火墙/, "C03", "防火墙"],
  [/支柱绝缘子/, "E15", "支柱绝缘子"],
  [/组合电器|HGIS|GIS/i, "E05", "组合电器"],
  [/高压套管|HVBushing/i, "E01", "高压套管"],
  [/主变|变压器|油浸变|transformer/i, "E01", "变压器"],
  [/断路器|circuitbreaker/i, "E06", "断路器"],
  [/隔离开关|接地开关/, "E07", "隔离开关"],
  [/电容器/, "E10", "电容器"],
  [/端子箱/, "M04", "端子箱"],
  [/屏柜|保护屏|测控柜|智能终端/, "E17", "二次屏柜"],
  [/开关柜|出线柜|进线柜|母线设备柜/, "E12", "开关柜"],
  [/建筑|楼层|屋面|房间|墙体|门窗/, "C02", "建筑构件"],
];

export interface BrowseHints {
  name: string;
  type?: readonly [string, string];
  system?: string;
  peers?: string;
  assembly?: readonly [string, string];
  isFacility: boolean;
}

function term(name: string) {
  const hit = terms.find(([re]) => re.test(name));
  return hit && ([hit[1], hit[2]] as const);
}

export function bestBrowseClass(
  entity: Pick<EngineeringEntity, "category" | "standardClass">,
  hints: BrowseHints,
): BrowseClass {
  const scores = new Map<string, { item: BrowseClass; score: number }>();
  const offer = (
    pair: readonly [string, string] | undefined,
    basis: BrowseClass["basis"],
    weight: number,
  ) => {
    if (!pair) return;
    const [category, label] = pair;
    const prev = scores.get(category);
    if (prev) prev.score += weight;
    else
      scores.set(category, { item: { category, label, basis }, score: weight });
  };
  const specific = entity.standardClass;
  if (specific) offer([specific.category, specific.label], "type", 10);
  offer(hints.type, "type", 8);
  offer(term(hints.name), "name", 7);
  offer(hints.assembly, "assembly", 5);
  if (entity.category && entity.category !== "U-OBJECT")
    offer([entity.category, categoryLabel(entity.category)], "family", 5);
  if (hints.system) offer(term(hints.system), "system", 3);
  if (hints.peers) offer([hints.peers, categoryLabel(hints.peers)], "peers", 2);
  let best: { item: BrowseClass; score: number } | undefined;
  for (const scored of scores.values())
    if (!best || scored.score > best.score) best = scored;
  return (
    best?.item ??
    (hints.isFacility
      ? { category: "C02", label: "建筑构件", basis: "form" }
      : { category: "C06", label: "站内设施", basis: "form" })
  );
}

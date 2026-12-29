import type {
  EngineeringEntity,
  ObjectEvidence,
  ObjectInterpretation,
} from "../types.js";
import { componentDefinition } from "../catalog/catalogLabels.js";
import { ownPhase } from "./assemblyMembers.js";
import { explicitIndependent } from "./prepareEvidence.js";
import {
  COMPOSITION_POLICY,
  declaredAssemblyCandidate,
} from "../compositionPolicy.js";

type Assembly = NonNullable<ObjectInterpretation["assembly"]>;
const roles: [RegExp, string, Assembly["kind"]][] = [
  [/安装轨|安装导轨|端子区/, "安装轨及端子区", "structure"],
  [/箱壳|箱体外壳|外形载体|本体外形|壳体/, "外壳", "structure"],
  [/土建接口|安装接口/, "安装接口", "interface"],
  [/分线箱|接线盒/, "接线附件", "part"],
  [/端子板(?:\s*\d+)?$/, "端子板", "part"],
  [/灯头|光源/, "灯头", "part"],
  [/电缆接头|终端头/, "电缆附件", "part"],
  [/接地端子|接地引出/, "接地端子", "part"],
];

function memberRole(row: ObjectEvidence, m: ObjectInterpretation): Assembly {
  const local = m.materialBoundary!.localName;
  const phase = ownPhase(
    local ? { ...row, name: local, designations: [] } : row,
  );
  const component = componentDefinition(m);
  const role = roles.find(([pattern]) => pattern.test(local ?? row.name));
  if (role)
    return { role: role[1], kind: role[2], roleBasis: "name", ...phase };
  const label = component?.label || m.standardClass?.label;
  return {
    role: label || "随附部件",
    kind: "part",
    roleBasis: label ? "type" : "context",
    ...phase,
  };
}

function separateReason(row: ObjectEvidence, m: ObjectInterpretation) {
  const b = m.materialBoundary!;
  if (b.parentConflict) return "material_parent_conflict";
  if (b.quantity === "conflict") return "material_quantity_conflict";
  if (explicitIndependent(row)) return "independent_function_identity";
  if (b.quantity === "separate") return "separately_counted_material";
  if (
    b.sameType &&
    (b.quantity !== "included" || !row.declaredPart) &&
    m.meaning === "object"
  )
    return "same_material_assembly";
}

function inferredMember(
  row: ObjectEvidence,
  m: ObjectInterpretation,
  hostId: string,
) {
  if (
    m.meaning !== "object" ||
    m.conflict ||
    m.independent ||
    m.componentType ||
    m.equipmentType?.status === "confirmed"
  )
    return false;
  if (row.identityCodes.some((p) => p.value !== row.identityCodes[0].value))
    return false;
  const b = m.materialBoundary!;
  if (b.quantity === "included" && row.declaredPart) return true;
  // Without PARTINDEX retain only a locally recognisable accessory with a
  // matching owner prefix. Never move an unrelated named or typed product.
  return (
    !row.declaredPart &&
    !!b.localName &&
    !row.identityCodes.length &&
    m.standardClass?.status !== "confirmed" &&
    compatibleAccessory(hostId, b.localName)
  );
}

// A missing PARTINDEX is common in partial exports. Only local functions
// compatible with this specific family qualify for the weaker fallback.
function compatibleAccessory(id: string, name: string) {
  switch (id) {
    case "material:lamps":
      return /(?:灯头|灯座|灯罩|端子板|接线盒)(?:\s*\d+)?$/.test(name);
    case "material:powerbox":
    case "material:terminalbox":
    case "material:maintenancebox":
    case "material:lightingbox":
      return /(?:安装轨|安装导轨|端子区|箱壳|箱体外壳|端子板)$/.test(name);
    case "material:cabletermination":
      return /(?:电缆接头|终端头|安装接口)$/.test(name);
    case "material:groundingmaterial":
      return /(?:接地端子|接地引出线?)$/.test(name);
    default:
      return false;
  }
}

export function resolveMaterialBoundary(
  row: ObjectEvidence,
  m: ObjectInterpretation,
  parent: ObjectInterpretation | undefined,
  host: EngineeringEntity | undefined,
  owners: Map<string, string | null>,
  associate: (proof: string, evidence: string) => EngineeringEntity,
): boolean {
  if (
    !m.materialBoundary ||
    !host ||
    host.standardClass?.kind !== "material" ||
    !parent ||
    parent.meaning !== "object" ||
    !["object", "part"].includes(m.meaning)
  )
    return false;
  parent.assembly ??= {
    role: host.standardClass.label,
    kind: "material",
    roleBasis: "type",
  };
  const reason = separateReason(row, m);
  if (reason) {
    m.meaning = "object";
    const entity = associate(reason, "source_assembly_only");
    if (
      reason !== "independent_function_identity" &&
      reason !== "separately_counted_material"
    )
      entity.boundaryStatus = "candidate";
    return true;
  }
  const inferred =
    !row.traits.luminaireTerminal &&
    inferredMember(row, m, host.standardClass.id);
  if (
    inferred ||
    row.traits.luminaireTerminal ||
    m.meaning === "part" ||
    declaredAssemblyCandidate(row, m)
  )
    m.assembly = memberRole(row, m);
  if (!inferred) return false;
  m.meaning = "part";
  m.independent = false;
  m.membershipStatus = "candidate";
  m.basis =
    m.materialBoundary.quantity === "included"
      ? "declared_material_quantity"
      : "material_accessory";
  m.membershipEvidence = [
    ...(row.composition?.flatMap((e) => e.evidence) ?? []),
    ...m.materialBoundary.evidence,
    "policy:" + COMPOSITION_POLICY.version + ":" + m.basis,
  ];
  if (m.objectRole)
    m.objectRole = {
      id: "part",
      status: "candidate",
      evidence: m.membershipEvidence,
    };
  owners.set(row.sourceId, host.id);
  return true;
}

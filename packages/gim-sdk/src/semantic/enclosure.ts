import type {
  EngineeringEntity,
  ObjectEvidence,
  ObjectInterpretation,
} from "./types.js";

export type Enclosure = NonNullable<ObjectEvidence["traits"]["enclosure"]>;

export function declaredEnclosure(term: string): Enclosure | undefined {
  switch (term.trim().toLowerCase()) {
    case "hvswitchcabinet":
    case "lvswitchcabinet":
      return "switchgear";
    case "prefabricatedcabin":
      return "cabin";
    case "secondarycabinet":
    case "controlpanel":
    case "protectioncabinet":
    case "protectionpanel":
    case "relayprotectioncabinet":
    case "measurementandcontrolcabinet":
      return "panel";
  }
}

export function enclosureOf(
  row: ObjectEvidence,
  m: Pick<ObjectInterpretation, "standardClass">,
): Enclosure | undefined {
  const category = m.standardClass?.category;
  if (
    category === "E12" &&
    !row.traits.enclosure &&
    /二次屏?柜/.test(row.name) &&
    row.designations.some((p) => /二次屏?柜/.test(p.value))
  )
    return "panel";
  if (category === "E20") return "cabin";
  if (category === "E12") return "switchgear";
  if (category === "E17") return "panel";
  if (row.traits.enclosure) return row.traits.enclosure;
  if (m.standardClass?.status === "confirmed") return;
  return (
    enclosureName(row.name) ??
    row.designations.map((p) => enclosureName(p.value)).find(Boolean)
  );
}

function enclosureName(name: string): Enclosure | undefined {
  if (/预制[舱仓](?:体)?(?:模型)?\d*$/.test(name)) return "cabin";
  if (/(?:开关柜|\d+kV(?:进线|出线|馈线|母线设备)柜)(?:模型)?\d*$/i.test(name))
    return "switchgear";
  if (/屏柜\d*$|(?:保护|测控|控制|通信)[屏柜]\d*$/.test(name)) return "panel";
}

export function weakEnclosureMember(
  host: EngineeringEntity,
  row: ObjectEvidence,
  m: ObjectInterpretation,
) {
  if (
    host.standardClass?.status === "confirmed" ||
    !enclosureName(host.name) ||
    m.conflict ||
    m.independent ||
    m.standardClass?.status === "confirmed" ||
    row.objectRoles?.some((r) => r.value === "independent")
  )
    return false;
  const local = m.componentType?.id;
  if (
    local
      ? ![
          "devices",
          "devices_in_cubicle",
          "cabinet",
          "civil_interface",
          "body",
          "cabinet_led",
        ].includes(local)
      : m.meaning !== "object" ||
        !!row.identityCodes.length ||
        !!row.traits.enclosure
  )
    return false;
  return row.composition?.some(
    (edge) =>
      edge.kind === "physical_assembly" &&
      edge.status === "confirmed" &&
      edge.parentSourceIds.length === 1 &&
      edge.parentSourceIds[0] === row.assemblyParentId,
  );
}

/** A physical container is not necessarily the functional owner of equipment
 * installed inside it. Type, attachment and local identity are separate facts. */
export function independentInstallation(
  host: EngineeringEntity | undefined,
  row: ObjectEvidence,
  m: ObjectInterpretation,
): boolean {
  if (
    !host ||
    !row.assemblyParentId ||
    m.conflict ||
    m.meaning !== "object" ||
    m.componentType?.status === "confirmed" ||
    row.objectRoles?.some((r) => r.value === "part")
  )
    return false;
  const category = host.standardClass?.category;
  if (category !== "E20" && category !== "E12" && category !== "E17")
    return false;
  if (
    !row.composition?.some(
      (e) =>
        e.status === "confirmed" &&
        e.parentSourceIds.length === 1 &&
        e.parentSourceIds[0] === row.assemblyParentId,
    )
  )
    return false;
  return separateUnit(category, row, m);
}

function separateUnit(
  host: string,
  row: ObjectEvidence,
  m: ObjectInterpretation,
) {
  const type = m.standardClass;
  const enclosure = enclosureOf(row, m);
  // Cabinet / Body (housing) and Devices (installed unit) are component terms.
  // A cabinet installed in a cabin has its own branch even without a tag.
  if (enclosure && (row.traits.enclosure || type?.status === "confirmed"))
    return host === "E20" || !row.declaredPart;
  if (row.declaredPart || type?.status !== "confirmed") return false;
  if (type.kind === "construction") return true;
  if (type.kind !== "equipment" && !["M05", "M10"].includes(type.category))
    return false;
  return host === "E20" || row.identityCodes.length > 0;
}

import {
  COMPOSITION_POLICY,
  componentHostCompatibility,
  declaredAssemblyCandidate,
  isEquipmentHost,
  separateInstallation,
  unclassifiedAssemblyCandidate,
} from "../compositionPolicy.js";
import type {
  EngineeringEntity,
  EngineeringSnapshot,
  ObjectEvidence,
  ObjectInterpretation,
  PendingWhole,
} from "../types.js";
import { contextualInterpretation } from "./contextualRecognition.js";
import { resolveMaterialBoundary } from "./materialBoundary.js";
import { independentInstallation, weakEnclosureMember } from "../enclosure.js";
import {
  explicitIndependent,
  isTransformerCategory as transformer,
  wholeName,
} from "./prepareEvidence.js";

type MembershipContext = {
  row: ObjectEvidence;
  m: ObjectInterpretation;
  sourceId: string;
  above: string | null;
  aboveCategory: string | undefined;
  parentMeaning: ObjectInterpretation | undefined;
  parentEquipment: boolean;
  disputed: ObjectEvidence["composition"];
  associate: (proof: string, evidence: string) => void;
};

interface OwnershipContext {
  ordered: readonly ObjectEvidence[];
  raw: ReadonlyMap<string, ObjectEvidence>;
  meaning: Map<string, ObjectInterpretation>;
  parents: ReadonlySet<string | undefined>;
  disputedComposition: ReadonlyMap<
    string,
    NonNullable<ObjectEvidence["composition"]>
  >;
  owners: Map<string, string | null>;
  pending: Map<string, PendingWhole>;
  entities: Map<string, EngineeringEntity>;
  relationships: EngineeringSnapshot["relationships"];
  diagnostics: EngineeringSnapshot["diagnostics"];
  addEntity: (
    seed: string,
    category: string,
    name: string,
    proof: string,
    sourceIds: string[],
    kind?: EngineeringEntity["kind"],
  ) => EngineeringEntity;
  bundle: (seed: string, reason: string, sourceIds: string[]) => unknown;
}

/** Remaining objects may share a physical assembly but never inherit a whole by default. */
function planSeparateObjectBoundary(
  m: Pick<ObjectInterpretation, "category">,
  aboveCategory: string | undefined,
  abovePending: boolean,
): { proof: string; association?: string } {
  if (aboveCategory === "U-OBJECT" && m.category !== "U-OBJECT")
    return {
      proof: "object_identity_parent_boundary_unknown",
      association: "unknown_parent_does_not_define_whole_boundary",
    };
  if (aboveCategory)
    return {
      proof: separateInstallation(m.category, aboveCategory)
        ? "independent_installation_object"
        : "object_identity_in_assembly",
      association: "source_assembly_only",
    };
  return {
    proof:
      !abovePending && m.category === "U-OBJECT"
        ? "outward_object_boundary_unconfirmed"
        : "object_identity",
  };
}
function resolveUnknownAssemblyMembership(
  { row, m, sourceId, above, parentEquipment, disputed }: MembershipContext,
  owners: OwnershipContext["owners"],
): boolean {
  if (!above) return false;
  const classifiedParent =
    parentEquipment && unclassifiedAssemblyCandidate(row, m);
  const declared =
    !classifiedParent && !disputed && declaredAssemblyCandidate(row, m);
  if (!declared && !classifiedParent) return false;
  m.meaning = "part";
  m.independent = false;
  m.basis = declared
    ? "declared_assembly_member"
    : "unclassified_equipment_assembly_member";
  m.membershipStatus = "candidate";
  m.membershipEvidence = [
    `assembly:${row.assemblyParentId}->${sourceId}`,
    ...(declared ? row.composition!.flatMap((edge) => edge.evidence) : []),
    `policy:${COMPOSITION_POLICY.version}:unclassified-assembly-member`,
  ];
  if (m.objectRole)
    m.objectRole = {
      id: "part",
      status: "candidate",
      evidence: m.membershipEvidence,
    };
  owners.set(sourceId, above);
  return true;
}

function resolveInstalledUnit(
  context: MembershipContext,
  host: EngineeringEntity | undefined,
  owners: OwnershipContext["owners"],
) {
  const { above, row, m, associate, disputed } = context;
  if (!above || !host || disputed) return false;
  if (weakEnclosureMember(host, row, m) && !declaredAssemblyCandidate(row, m)) {
    m.meaning = "part";
    m.independent = false;
    m.basis = "enclosure_assembly_candidate";
    m.membershipEvidence = [
      `assembly:${row.assemblyParentId}->${row.sourceId}`,
    ];
    m.membershipStatus = "candidate";
    owners.set(row.sourceId, above);
    return true;
  }
  if (!independentInstallation(host, row, m)) return false;
  m.independent = true;
  associate("independent_installation_object", "source_assembly_only");
  return true;
}

function resolveExplicitIndependent({
  m,
  associate,
}: MembershipContext): boolean {
  if (!m.independent) return false;
  associate("independent_function_identity", "source_assembly_only");
  return true;
}

export function resolveOwnership({
  ordered,
  raw,
  meaning,
  parents,
  disputedComposition,
  owners,
  pending,
  entities,
  relationships,
  diagnostics,
  addEntity,
  bundle,
}: OwnershipContext): void {
  const equipmentContexts = new Map<string, boolean>();
  const declaredEquipment = (value: ObjectInterpretation) =>
    isEquipmentHost(value) &&
    ![
      "object_name",
      "standard_name_candidate",
      "family_identity_candidate",
      "unknown",
    ].includes(value.basis);
  function resolveConflictingClassification({
    m,
    sourceId,
    associate,
  }: MembershipContext): boolean {
    if (m.basis !== "attribute_conflict") return false;
    if (m.independent && m.objectRole?.status === "confirmed")
      associate("declared_independent_boundary", "source_assembly_only");
    else bundle(sourceId, "object_attributes_conflict", [sourceId]);
    return true;
  }

  function resolveMissingComposition({
    row,
    m,
    sourceId,
  }: MembershipContext): boolean {
    if (!(
      row.assemblyParentId &&
      !raw.has(row.assemblyParentId) &&
      row.composition?.length &&
      !explicitIndependent(row)
    ))
      return false;
    bundle(sourceId, "composition_parent_missing", [sourceId]);
    m.membershipStatus = "unresolved";
    diagnostics.push({
      kind: "composition_parent_missing",
      identity: sourceId,
      name: row.name,
    });
    return true;
  }

  function resolveDisputedComposition({
    row,
    m,
    sourceId,
    disputed,
  }: MembershipContext): boolean {
    if (row.assemblyParentId || !disputed || explicitIndependent(row))
      return false;
    bundle(sourceId, "composition_parent_unresolved", [sourceId]);
    m.membershipStatus = "unresolved";
    m.membershipEvidence = disputed.flatMap((edge) => edge.evidence);
    diagnostics.push({
      kind: "composition_parent_unresolved",
      identity: sourceId,
      name: row.name,
    });
    return true;
  }

  function resolveLuminaireMembership({
    row,
    m,
    sourceId,
    above,
    parentMeaning,
  }: MembershipContext): boolean {
    if (!(
      above &&
      row.traits.luminaireTerminal &&
      !explicitIndependent(row) &&
      !m.conflict &&
      m.meaning === "object" &&
      m.category === "U-OBJECT" &&
      parentMeaning?.standardClass?.id === "material:lamps" &&
      row.composition?.some(
        (edge) =>
          edge.kind === "physical_assembly" && edge.status === "confirmed",
      )
    ))
      return false;
    m.meaning = "part";
    m.basis = "luminaire_terminal_assembly";
    m.membershipStatus = "candidate";
    m.membershipEvidence = [
      row.traits.luminaireTerminal.evidenceId,
      `assembly:${row.assemblyParentId}->${sourceId}`,
    ];
    owners.set(sourceId, above);
    return true;
  }

  function resolveEquipmentAssemblyMembership({
    row,
    m,
    sourceId,
    above,
    parentEquipment,
  }: MembershipContext): boolean {
    if (!(
      above &&
      entities.has(above) &&
      parentEquipment &&
      !explicitIndependent(row) &&
      !m.conflict &&
      m.componentType?.status !== "confirmed" &&
      !unclassifiedAssemblyCandidate(row, m) &&
      row.composition?.some(
        (edge) =>
          edge.kind !== "object_decomposition" && edge.status === "confirmed",
      ) &&
      !["source_only", "container", "detail", "neutral_set"].includes(m.meaning)
    ))
      return false;
    // An equipment type/code/designation describes the member, not a new whole.
    m.meaning = "part";
    m.independent = false;
    m.membershipStatus = "confirmed";
    m.basis = "source_composition_member";
    m.membershipEvidence = [
      ...new Set(
        row.composition
          .flatMap((edge) => edge.evidence)
          .concat(`policy:${COMPOSITION_POLICY.version}:whole-boundary`),
      ),
    ];
    owners.set(sourceId, above);
    return true;
  }

  function resolveNeutralSetMembership({
    row,
    m,
    sourceId,
    above,
    aboveCategory,
  }: MembershipContext): boolean {
    if (!(m.meaning === "neutral_set")) return false;
    if (transformer(aboveCategory) && !explicitIndependent(row)) {
      owners.set(sourceId, above);
      m.membershipStatus = "confirmed";
      m.membershipEvidence = [`assembly:${row.assemblyParentId}->${sourceId}`];
    } else bundle(sourceId, "neutral_set_main_unresolved", [sourceId]);
    return true;
  }

  function resolveComponentMembership({
    row,
    m,
    sourceId,
    above,
    disputed,
  }: MembershipContext): boolean {
    if (!(
      above &&
      entities.has(above) &&
      m.componentType?.status === "confirmed" &&
      !explicitIndependent(row)
    ))
      return false;
    const host = entities.get(above)!;
    const compatibility = componentHostCompatibility(m, host);
    m.membershipEvidence = [
      ...(m.componentType.evidence ?? []),
      `assembly:${row.assemblyParentId}->${sourceId}`,
      `policy:${COMPOSITION_POLICY.version}:${m.componentType.id}`,
    ];
    if (compatibility === "compatible" && !disputed) {
      m.meaning = "part";
      m.independent = false;
      m.basis = "configured_component_assembly";
      m.membershipStatus = "confirmed";
      owners.set(sourceId, above);
    } else if (
      (compatibility !== "incompatible" && (row.declaredPart || disputed)) ||
      (row.declaredPart &&
        !disputed &&
        host.standardClass?.kind === "material" &&
        m.componentType.id !== "hv_bushing")
    ) {
      m.meaning = "part";
      m.independent = false;
      m.membershipStatus = "candidate";
      m.basis = disputed
        ? "composition_parent_unresolved"
        : "declared_assembly_member";
      owners.set(sourceId, above);
    } else {
      const reason =
        compatibility === "unconfigured"
          ? "component_host_unconfigured"
          : "component_host_incompatible";
      bundle(sourceId, reason, [sourceId]);
      m.membershipStatus = "unresolved";
      diagnostics.push({ kind: reason, identity: sourceId, name: row.name });
    }
    return true;
  }

  function resolveSourceOnlyMembership({
    m,
    sourceId,
    above,
  }: MembershipContext): boolean {
    if (!["source_only", "container", "detail"].includes(m.meaning))
      return false;
    owners.set(sourceId, above);
    return true;
  }

  function resolveDeclaredPartMembership({
    row,
    m,
    sourceId,
    above,
  }: MembershipContext): boolean {
    if (!(m.meaning === "part")) return false;
    if (
      m.componentType &&
      m.componentType.status !== "confirmed" &&
      !row.objectRoles?.some((p) => p.value === "part")
    ) {
      bundle(sourceId, "component_type_unresolved", [sourceId]);
      m.membershipStatus = "unresolved";
    } else if (above) {
      owners.set(sourceId, above);
      m.membershipStatus = "confirmed";
      m.membershipEvidence = [
        ...(row.objectRoles?.map((p) => p.evidenceId) ?? []),
        `assembly:${row.assemblyParentId}->${sourceId}`,
      ];
    } else bundle(sourceId, "component_whole_unresolved", [sourceId]);
    return true;
  }

  function assignOne(sourceId: string): void {
    const row = raw.get(sourceId)!;
    const original = meaning.get(sourceId)!;
    const above =
      (row.assemblyParentId && owners.get(row.assemblyParentId)) || null;
    const parentMeaning = row.assemblyParentId
      ? meaning.get(row.assemblyParentId)
      : undefined;
    const parentEquipment = !!(
      row.assemblyParentId &&
      (equipmentContexts.get(row.assemblyParentId) ||
        (parentMeaning && declaredEquipment(parentMeaning)))
    );
    const host = above ? entities.get(above) : undefined;
    const m = contextualInterpretation(
      row,
      original,
      parentEquipment,
      host,
      parents,
    );
    if (original !== m) meaning.set(sourceId, m);
    const aboveCategory = host?.category;
    const associate = (proof: string, evidence: string) => {
      const entity = addEntity(
        sourceId,
        m.category,
        wholeName(row, m.category),
        proof,
        [sourceId],
      );
      if (above)
        relationships.push({
          from: entity.id,
          to: above,
          kind: "associated_with",
          evidence,
        });
      return entity;
    };
    const disputed = disputedComposition.get(sourceId);
    if (disputed && row.assemblyParentId)
      diagnostics.push({
        kind: "composition_parent_unresolved",
        identity: sourceId,
        name: row.name,
      });
    const context: MembershipContext = {
      row,
      m,
      sourceId,
      above,
      aboveCategory,
      parentMeaning,
      parentEquipment,
      disputed,
      associate,
    };
    // Earlier strategies own stronger evidence and their diagnostics. Commit
    // only the first match before a later child observes this assignment.
    const resolved =
      resolveConflictingClassification(context) ||
      resolveMissingComposition(context) ||
      resolveDisputedComposition(context) ||
      resolveMaterialBoundary(row, m, parentMeaning, host, owners, associate) ||
      resolveLuminaireMembership(context) ||
      resolveInstalledUnit(context, host, owners) ||
      resolveEquipmentAssemblyMembership(context) ||
      resolveNeutralSetMembership(context) ||
      resolveComponentMembership(context) ||
      resolveSourceOnlyMembership(context) ||
      resolveDeclaredPartMembership(context) ||
      resolveUnknownAssemblyMembership(context, owners) ||
      resolveExplicitIndependent(context);
    if (!resolved) {
      const boundary = planSeparateObjectBoundary(
        m,
        aboveCategory,
        above !== null && pending.has(above),
      );
      if (boundary.association) associate(boundary.proof, boundary.association);
      else
        addEntity(
          sourceId,
          m.category,
          wholeName(row, m.category),
          boundary.proof,
          [sourceId],
        );
    }
    equipmentContexts.set(
      sourceId,
      declaredEquipment(m) ||
        (parentEquipment &&
          ["part", "container", "detail", "source_only"].includes(m.meaning)),
    );
  }
  function assign(sourceId: string): void {
    // Cyclic members already own pending groups. Walk the remaining chain
    // iteratively so a deep valid assembly does not consume the JS stack.
    const chain: string[] = [];
    let cursor: string | undefined = sourceId;
    while (cursor && raw.has(cursor) && !owners.has(cursor)) {
      chain.push(cursor);
      cursor = raw.get(cursor)!.assemblyParentId;
    }
    for (let i = chain.length - 1; i >= 0; i--) assignOne(chain[i]);
  }
  for (const row of ordered)
    if (meaning.get(row.sourceId)!.meaning !== "neutral_set")
      assign(row.sourceId);
  for (const row of ordered) assign(row.sourceId);
}

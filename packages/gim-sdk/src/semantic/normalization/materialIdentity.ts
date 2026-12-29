import type {
  ObjectEvidence,
  ObjectInterpretation,
  EvidenceValue,
} from "../types.js";
import { interpretRecognitionObject } from "../classify.js";

type Boundary = NonNullable<ObjectInterpretation["materialBoundary"]>;
type Attachment = NonNullable<ObjectEvidence["materialAttachment"]>;

function declaredQuantity(input: Attachment | undefined) {
  if (!input?.quantity.length && !input?.separatelyCounted.length)
    return { quantity: "unspecified" as const, evidence: [] };
  const modes = new Set<Boundary["quantity"]>(),
    evidence: string[] = [];
  function add(p: EvidenceValue, mode: Boundary["quantity"]) {
    evidence.push(p.evidenceId);
    modes.add(mode);
  }
  for (const p of input?.quantity ?? []) {
    const text = p.value.trim();
    if (/^(独立计量|单独计量|单列计量)$/.test(text)) add(p, "separate");
    if (
      /^(随(?:上级|箱体|本体|母体|主件|整机|总成)计量|不单独计量|不重复计量)$/.test(
        text,
      )
    )
      add(p, "included");
  }
  for (const p of input?.separatelyCounted ?? []) {
    if (/^(是|1|true|yes)$/i.test(p.value.trim())) add(p, "separate");
    if (/^(否|0|false|no)$/i.test(p.value.trim())) add(p, "included");
  }
  const quantity: Boundary["quantity"] =
    modes.size > 1
      ? "conflict"
      : (modes.values().next().value ?? "unspecified");
  return { quantity, evidence };
}

function parentConflict(
  input: Attachment | undefined,
  ownerIds: readonly string[] = [],
) {
  if (!input?.declaredParents.length) return false;
  const ids = new Set(input.declaredParents);
  return ids.size > 1 || ownerIds.some((id) => !ids.has(id));
}

// Only a complete name of the physical parent followed by a path separator
// supplies context. A number, a similar label or a common substring cannot.
function localLabel(value: string, parent: ObjectEvidence) {
  const name = value.trim();
  const strip = (prefix: string) => {
    const token = prefix.trim();
    if (
      token.length < 2 ||
      name.slice(0, token.length).toLowerCase() !== token.toLowerCase()
    )
      return;
    const suffix = name.slice(token.length);
    return /^(?:\s*(?:::|[·•>＞|｜/／：:_])\s*|\s+[-–—]\s+)(.+)$/u
      .exec(suffix)?.[1]
      ?.trim();
  };
  const own = strip(parent.name);
  if (own) return own;
  for (const p of parent.designations) {
    const label = strip(p.value);
    if (label) return label;
  }
}

function scopedNames(row: ObjectEvidence, parent: ObjectEvidence) {
  const short = localLabel(row.name, parent);
  let title = short;
  const local = <T extends EvidenceValue>(v: T): T => {
    const value = localLabel(v.value, parent);
    if (!value) return v;
    title ??= value;
    return { ...v, value };
  };
  const scoped = {
    ...row,
    name: short ?? row.name,
    designations: row.designations.map(local),
    identityNames: row.identityNames.map(local),
    names: row.names?.map(local),
  };
  // A reused template may only have the qualified name in MODEL. It
  // must agree with both the physical parent's name and this part's name.
  if (
    !title &&
    row.name.trim() &&
    row.assemblyModels?.some(
      (p) =>
        localLabel(p.value, parent)?.toLowerCase() ===
        row.name.trim().toLowerCase(),
    )
  )
    title = row.name.trim();
  return { scoped, title };
}

/** Scope lexical fallback before bank formation. Preserve raw name, type,
 * field locations, object role and all independently declared identities. */
export function interpretMaterialChild(
  row: ObjectEvidence,
  parent: ObjectEvidence,
  material: NonNullable<ObjectInterpretation["standardClass"]>,
  hasChildren: boolean,
  localRows: Map<string, ObjectEvidence>,
): ObjectInterpretation {
  if (
    !row.composition?.some(
      (e) =>
        e.kind === "physical_assembly" &&
        e.status === "confirmed" &&
        e.parentSourceIds.length === 1 &&
        e.parentSourceIds[0] === parent.sourceId,
    )
  )
    return interpretRecognitionObject(row, hasChildren);
  const { scoped, title } = scopedNames(row, parent);
  if (title) localRows.set(row.sourceId, scoped);
  const m = interpretRecognitionObject(scoped, hasChildren);
  m.sourceName = row.name;
  m.materialBoundary = {
    ...declaredQuantity(row.materialAttachment),
    sameType:
      m.standardClass?.id === material.id &&
      m.standardClass.status === "confirmed" &&
      material.status === "confirmed",
    ...(title && { localName: title }),
    ...(parentConflict(row.materialAttachment, parent.materialIds) && {
      parentConflict: true,
    }),
  };
  return m;
}

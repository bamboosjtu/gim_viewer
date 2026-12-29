import policy from "./systemPurpose.json";
import type { EngineeringEntity } from "../types.js";
import type { EvidenceValue } from "../../shared/contracts.js";

import type { NamedSystem } from "./policyFingerprints.js";
export type SystemPurpose = NamedSystem | "distribution";
export interface DeclaredSystemEvidence {
  purpose: SystemPurpose;
  voltage?: number;
  unit?: string;
  /** Addresses of the source fields supplying this system, voltage and unit. */
  evidenceIds: string[];
}
export interface SystemDeclaration {
  names: EvidenceValue[];
  /** Source adapters supply this list, including an empty list for an unrecognized declaration. */
  systems?: DeclaredSystemEvidence[];
}

const patterns: Array<{ purpose: NamedSystem; pattern: RegExp }> = [];
const categoryPurposes = new Map<string, NamedSystem>();
const classPurposes = new Map<string, NamedSystem>();
for (const purpose of Object.keys(policy.systems) as NamedSystem[]) {
  const entry = policy.systems[purpose];
  patterns.push({ purpose, pattern: new RegExp(entry.pattern) });
  for (const code of entry.recognitionCodes)
    categoryPurposes.set(code, purpose);
  if ("standardClassIds" in entry)
    for (const id of entry.standardClassIds) classPurposes.set(id, purpose);
}
export function categorySystemPurpose(
  code: string,
  standardClass: EngineeringEntity["standardClass"],
) {
  return (
    (standardClass?.status === "confirmed"
      ? classPurposes.get(standardClass.id)
      : undefined) ?? categoryPurposes.get(code)
  );
}
const levels = new Set(policy.distribution.levelsKv);
const systemLabel = new RegExp(policy.distribution.systemLabel);
const unitLabel = new RegExp(policy.distribution.unitLabel);
const genericContext = new RegExp(policy.genericContext);
export const normalize = (name: string) =>
  name.normalize("NFKC").trim().replace(/\s+/g, " ");
export const keyOf = (name: string) =>
  normalize(name).replace(/\s/g, "").toLowerCase();
export const validContextName = (name: string) =>
  !!normalize(name) &&
  !/^(?:-|--|其他|其它|无|未命名|未定义|未指定|默认|NULL\d*|None|Undefined|IFC\w*|Default(?:[ _-]*(?:Building|Storey|Level|Project|Site))?|Building|Storey|Project|Site|建筑|站区)(?:\s*#?\s*\d*)?$/i.test(
    normalize(name),
  ) &&
  !name.startsWith("&");
function declaredVoltage(name: string): number | undefined {
  // A range describes a class of systems, not one operating voltage.
  if (
    /[<>≤≥]/.test(normalize(name)) ||
    /\d\s*(?:[-~～—]|至|到)\s*\d+(?:\.\d+)?\s*(?:kV|千伏)/i.test(name)
  )
    return undefined;
  const matches = [...name.matchAll(/(\d+(?:\.\d+)?)\s*(?:kV|千伏)/gi)]
    .map((m) => Number(m[1]))
    .filter((n) => levels.has(n));
  const unique = [...new Set(matches)];
  return unique.length === 1 ? unique[0] : undefined;
}

/** A building field may contain an exported system label. It never declares the object's system. */
export function isSystemLabel(name: string): boolean {
  const key = keyOf(name);
  return patterns.some(({ pattern }) => pattern.test(key));
}

function fieldSystems(
  name: string,
  kv: number | undefined,
  unit: boolean,
): SystemPurpose[] {
  const key = keyOf(name).replace(
    /^(?:#\d+|\d+号|\d+#)(?=主变(?:压器)?系统$)/,
    "",
  );
  const matches = patterns
    .filter(({ pattern }) => pattern.test(key))
    .map((row) => row.purpose);
  if (kv !== undefined && (unit || (!matches.length && systemLabel.test(name))))
    return ["distribution"];
  return matches;
}

/** Interpret one ordered source path. A more specific bay may supply the unit; competing systems retain separate evidence. */
export function adaptSystemDeclaration(names: EvidenceValue[]) {
  const systems: DeclaredSystemEvidence[] = [];
  let current: DeclaredSystemEvidence | undefined;
  for (const field of names) {
    if (field.confidence === "candidate" || !validContextName(field.value))
      continue;
    const name = normalize(field.value),
      kv = declaredVoltage(name),
      unit = unitLabel.test(name);
    const sameBaySystem =
      current &&
      (current.purpose !== "distribution" ||
        kv === undefined ||
        kv === current.voltage);
    const matches = unit && sameBaySystem ? [] : fieldSystems(name, kv, unit);
    if (!matches.length) {
      if (
        current &&
        !genericContext.test(name) &&
        (!current.unit ||
          (unit && kv !== undefined && current.purpose === "distribution"))
      ) {
        current.unit = name;
        current.evidenceIds.push(field.evidenceId);
      }
      continue;
    }
    for (const purpose of matches) {
      const voltage = purpose === "distribution" ? kv : undefined;
      if (current?.purpose === purpose && current.voltage === voltage) {
        current.evidenceIds.push(field.evidenceId);
      } else {
        current = {
          purpose,
          ...(voltage !== undefined ? { voltage } : {}),
          evidenceIds: [field.evidenceId],
        };
        systems.push(current);
      }
      if (unit) current.unit = name;
    }
    // A following unit cannot distinguish candidates matched by the same label.
    if (matches.length > 1) current = undefined;
  }
  return { names, systems };
}

/** Raw declared values remain supported for independent SDK callers. */
export function declarationSystems(
  declaration: SystemDeclaration,
): DeclaredSystemEvidence[] {
  return (
    declaration.systems ?? adaptSystemDeclaration(declaration.names).systems
  );
}

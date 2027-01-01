import type {
  HNumModFile,
  PRecord,
  TowerPartStart,
} from "@gim/gim-primitives/geometry/ir.js";
import { resolveTowerTopology } from "./towerTopology.js";

export interface SelectedTowerHeight {
  heightMm: number;
  subLegs?: readonly number[];
  /** MODLEG in local order III, II, I, IV. Undefined means no leg evidence. */
  reductionsMm?: readonly number[];
}
/** The caller supplies the confirmed height/sublegs. Preserve coordinates relative to the highest tower's base plane. */
export function selectTowerParts(
  source: HNumModFile,
  choice: SelectedTowerHeight,
) {
  const topology = resolveTowerTopology(source),
    matches = source.hRecords.filter((h) => h.height === choice.heightMm);
  const h = matches.length === 1 ? matches[0] : undefined,
    body = h ? source.bodySections.findIndex((b) => b.name === h.body) : -1;
  const missing: string[] = [];
  if (!h || body < 0)
    return {
      selectionKey: JSON.stringify([choice.heightMm, "unresolved"]),
      sections: topology,
      confirmed: false,
      missing: ["unresolved-height"],
    };
  const leg = h.leg ? Number(h.leg.slice(3)) : undefined;
  const { selected, subLegs } = selectedPoints(
    source,
    choice,
    leg,
    body,
    missing,
  );
  const memberScopesResolved = missing.length === 0;
  const sections = topology.map((s) => ({
    ...s,
    points: s.points.filter((p) => selected.has(p)),
    // A file-wide R block may physically follow the last SubLeg. Membership follows its resolved endpoints.
    rods: s.rods.filter((r) => {
      if (r.start && r.end) return selected.has(r.start) && selected.has(r.end);
      // A trailing reference block can describe any Body. With no resolved endpoint
      // its membership is indeterminate; retain the declaration for the skeleton diagnostic.
      const endpoint = r.start ?? r.end;
      if (endpoint && !selected.has(endpoint)) return false;
      missing.push(`unresolved-rod:${s.sectionIndex}:${r.ordinal}`);
      return true;
    }),
    // Section headers scope P nodes. Exporters may put the template G table after all rods.
    ports: s.ports,
  }));
  return {
    selectionKey: JSON.stringify([
      h.height,
      h.body,
      h.leg,
      choice.reductionsMm,
      [...subLegs].sort((a, b) => a - b),
    ]),
    sections,
    confirmed: missing.length === 0,
    memberScopesResolved,
    missing,
  };
}

function belongsToFoot(
  point: PRecord,
  start: TowerPartStart,
  byFoot: (TowerPartStart | undefined)[],
  missing: string[],
) {
  if (!point.x || !point.y) {
    if (byFoot.every((s) => s === start)) return true;
    missing.push("axis-foot:" + point.id);
    return false;
  }
  const q = point.x < 0 ? (point.y < 0 ? 0 : 1) : point.y > 0 ? 2 : 3;
  return byFoot[q] === start;
}
function selectedPoints(
  source: HNumModFile,
  choice: SelectedTowerHeight,
  leg: number | undefined,
  body: number,
  missing: string[],
) {
  const selected = new Set<PRecord>(),
    subLegs = new Set(choice.subLegs);
  const scopes = source.bodySections[body].partStarts ?? [];
  if (
    leg !== undefined &&
    !scopes.some((s) => s.kind === "leg" && s.leg === leg)
  )
    missing.push("unresolved-leg");
  const alternatives = scopes.filter(
    (s) => s.kind === "subleg" && s.leg === leg,
  );
  const byFoot =
    choice.reductionsMm?.length === 4 && alternatives.length
      ? choice.reductionsMm.map((offset, i) => {
          const options = alternatives.filter(
            (s) => s.offsetMm != null && Math.abs(s.offsetMm - offset) < 1e-5,
          );
          if (options.length !== 1) {
            missing.push("ambiguous-foot:" + i);
            return;
          }
          return options[0];
        })
      : undefined;
  if (alternatives.length && !byFoot && !subLegs.size)
    missing.push("unspecified-subleg");
  for (const id of subLegs)
    if (!scopes.some((s) => s.leg === leg && s.subleg === id))
      missing.push("unresolved-subleg:" + id);
  for (let n = 0; n <= body; n++) {
    const b = source.bodySections[n],
      starts = b.partStarts ?? [{ kind: "body", point: 0 } as const];
    for (const [i, start] of starts.entries()) {
      const include =
        start.kind === "body" ||
        (n === body &&
          start.leg === leg &&
          (start.kind === "leg" ||
            (start.subleg !== undefined &&
              (byFoot ? byFoot.includes(start) : subLegs.has(start.subleg)))));
      if (include)
        for (
          let j = start.point;
          j < (starts[i + 1]?.point ?? b.points.length);
          j++
        ) {
          const point = b.points[j];
          if (start.kind === "subleg" && byFoot) {
            if (!belongsToFoot(point, start, byFoot, missing)) continue;
          }
          selected.add(point);
        }
    }
  }
  return { selected, subLegs };
}

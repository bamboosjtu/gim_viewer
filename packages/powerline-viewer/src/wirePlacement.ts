import { SourceMatrixDecoder } from "@gim/gim-sdk/parser";
import { bundleScale, type localFrame } from "@gim/powerline-core/spatial.js";
import { Vector3 } from "three";
import type { Site, Wire } from "./switch.js";

type Frame = ReturnType<typeof localFrame>;
type Side = 0 | 1;
const radians = Math.PI / 180;
const up = new Vector3(0, 0, 1);

function readEnd(wire: Wire, side: Side) {
  const split = Number(wire.fields.SPLIT || 1);
  if (!Number.isInteger(split) || split < 1 || split > 32) return;
  const prefix = "POINT" + side + ".";
  const raw = wire.fields[prefix + "BLHA"]?.split(",")[3]?.trim();
  const angle = raw && Number.isFinite(+raw) ? +raw : undefined;
  const decoder = new SourceMatrixDecoder();
  const offsets: number[][] = [];
  for (let n = 0; n < split; n++) {
    const value = wire.fields[prefix + "MATRIX" + n];
    const matrix = value && decoder.read(value);
    if (!matrix) return;
    offsets.push(matrix.slice(12, 15));
  }
  if (decoder.evidence.project && decoder.evidence.appendix) return;
  const scale = bundleScale(offsets, wire.spacing, "preview");
  return { offsets, scale, layout: decoder.layout, angle };
}

type End = ReturnType<typeof readEnd>;
type Evidence = {
  site: Site;
  units: Map<string, number>;
  axes: Map<string, number>;
};

function observe(
  evidence: Evidence,
  end: NonNullable<End>,
  peer: string | undefined,
  direction: number | undefined,
) {
  const { units, axes, site } = evidence;
  if (end.scale) {
    const prev = units.get(end.layout) ?? end.scale;
    units.set(end.layout, prev === end.scale ? prev : 0);
  }
  if (peer && direction != null && site.angle != null) {
    // Count a physical span once, irrespective of lane count and parallel circuits.
    axes.set(peer, Math.cos(2 * (direction - site.angle * radians)));
  }
}

function reference(evidence: Map<string, Evidence>, wire: Wire, side: Side) {
  const id = side ? wire.to : wire.from;
  const coord = side ? wire.end : wire.start;
  const item = id ? evidence.get(id) : undefined;
  // A contradictory origin cannot contribute evidence to another tower.
  const point = item?.site.coord;
  if (point && point[0] === coord[0] && point[1] === coord[1]) return item;
}

/** Standard local Y points north at zero deviation. Some deliveries encode
 * the bearing of local Y from east. Only switch axes with consistent evidence
 * from the referenced spans. Never assign tower IDs from geographic proximity. */
function rotationCorrection(axes: Map<string, number>) {
  if (!axes.size) return;
  const score = [...axes.values()].reduce((a, b) => a + b, 0) / axes.size;
  if (score > 0.5) return -90;
  if (score < -0.5) return 0;
}

function placedEnd(
  end: End,
  evidence: Evidence | undefined,
  correction: number,
  origin: Vector3,
) {
  if (!end) return [];
  const scale =
    end.scale ??
    evidence?.units.get(end.layout) ??
    (end.layout === "a3-21-example" ? 0.001 : undefined);
  if (!scale) return [];
  const angle = end.angle ?? evidence?.site.angle;
  const rotation = angle == null ? 0 : (angle + correction) * radians;
  return end.offsets.map((offset) =>
    new Vector3()
      .fromArray(offset)
      .multiplyScalar(scale)
      .applyAxisAngle(up, rotation)
      .add(origin),
  );
}

export function wirePlacement(sites: Site[], wires: Wire[], frame: Frame) {
  const evidence = new Map<string, Evidence>();
  for (const site of sites)
    evidence.set(site.id, { site, units: new Map(), axes: new Map() });
  const ends = new Map<Wire, [End, End]>();
  for (const wire of wires) {
    const pair: [End, End] = [readEnd(wire, 0), readEnd(wire, 1)];
    ends.set(wire, pair);
    const [x, y] = frame(wire.start),
      [u, v] = frame(wire.end);
    const direction =
      wire.jump || (x === u && y === v) ? undefined : Math.atan2(v - y, u - x);
    for (const side of [0, 1] as const) {
      const end = pair[side],
        ref = reference(evidence, wire, side);
      if (end && ref) observe(ref, end, side ? wire.from : wire.to, direction);
    }
  }
  const corrections = new Map<string, number>();
  for (const [id, item] of evidence) {
    const correction = rotationCorrection(item.axes);
    if (correction != null) corrections.set(id, correction);
  }
  // Extend a unanimous convention to ambiguous turns, never across mixed frames.
  const consensus = new Set(corrections.values());
  const fallback = consensus.size === 1 && consensus.has(-90) ? -90 : 0;
  const rotation = (id?: string) =>
    id && evidence.get(id)?.axes.size ? (corrections.get(id) ?? fallback) : 0;
  const oriented = sites.map((site) =>
    site.angle == null
      ? site
      : { ...site, angle: site.angle + rotation(site.id) },
  );
  function points(wire: Wire, side: Side) {
    let ref = reference(evidence, wire, side);
    const pair = ends.get(wire);
    // A jumper may reference strings at opposite ends of a span while both
    // matrices explicitly use the same tower frame. Share only the frame.
    if (
      !ref &&
      wire.jump &&
      pair?.[0] &&
      pair[0].layout === pair[1]?.layout &&
      wire.fields["POINT0.BLHA"] &&
      wire.fields["POINT0.BLHA"] === wire.fields["POINT1.BLHA"] &&
      wire.start.every((v, i) => v === wire.end[i])
    ) {
      ref = reference(evidence, wire, side ? 0 : 1);
    }
    return placedEnd(
      pair?.[side],
      ref,
      rotation(ref?.site.id),
      new Vector3(...frame(side ? wire.end : wire.start)),
    );
  }
  return { sites: oriented, points };
}

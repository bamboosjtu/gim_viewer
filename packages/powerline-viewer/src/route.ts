import { SpatialBlocks, packLines } from "./lod.js";
import { Corridor } from "./corridor.js";
import * as T from "three";
import { SourceMatrixDecoder } from "@gim/gim-sdk/parser";
import {
  localFrame,
  bundleScale,
  validLocation,
} from "@gim/powerline-core/spatial.js";
import type { LineInput, Point, Wire } from "./switch.js";

type Frame = ReturnType<typeof localFrame>;
const V = T.Vector3;
const up = new V(0, 0, 1);
function endPoints(w: Wire, side: number, frame: Frame) {
  const coord = side === 0 ? w.start : w.end,
    center = new V(...frame(coord));
  const raw = w.fields["POINT" + side + ".BLHA"]?.split(",");
  const az = raw?.[3]?.trim() ? Number(raw[3]) : NaN;
  const split = Number(w.fields.SPLIT || 1);
  if (!Number.isInteger(split) || split < 1 || split > 32) return [];
  const decoder = new SourceMatrixDecoder();
  const offsets: number[][] = [];
  for (let n = 0; n < split; n++) {
    const value = w.fields["POINT" + side + ".MATRIX" + n];
    const matrix = value && decoder.read(value);
    if (!matrix) return [];
    offsets.push(matrix.slice(12, 15));
  }
  const scale = bundleScale(offsets, w.spacing);
  // This source variant stores local offsets in mm and an explicit sag in m.
  const local =
    w.sag != null && decoder.evidence.appendix === split && Number.isFinite(az);
  if (!scale && !local) return [];
  return offsets.map((o) => {
    const point = new V().fromArray(o).multiplyScalar(scale ?? 0.001);
    if (local) point.applyAxisAngle(up, (az * Math.PI) / 180);
    return point.add(center);
  });
}
export function paths(w: Wire, frame: Frame, coarse = false) {
  const a = endPoints(w, 0, frame),
    b = endPoints(w, 1, frame);
  if (!a.length || a.length !== b.length) {
    if (w.jump) return [];
    return [[new V(...frame(w.start)), new V(...frame(w.end))]];
  }
  return (coarse ? a.slice(0, 1) : a).map((start, i) => {
    const end = b[i];
    if (w.jump || !w.sag || !(w.sag > 0 && w.sag < start.distanceTo(end)))
      return [start, end];
    return Array.from({ length: coarse ? 3 : 33 }, (_, n) => {
      const f = n / (coarse ? 2 : 32),
        pt = start.clone().lerp(end, f);
      pt.z -= 4 * w.sag! * f * (1 - f);
      return pt;
    });
  });
}
export function overview(input: LineInput) {
  const sites = input.sites.filter((s) => validLocation(s.coord));
  const origin =
    sites.find((s) => s.coord[2] != null)?.coord ?? sites[0]?.coord;
  if (!origin) throw Error("没有可定位的塔位");
  const frame = localFrame(origin);
  const root = new T.Group(),
    bounds = new T.Box3();
  const byId = new Map<string, T.Box3>();
  function position(p: Point) {
    return new V(...frame(p));
  }
  const locations = sites.map((s) => position(s.coord));
  locations.forEach((q, i) => {
    bounds.expandByPoint(q);
    byId.set(sites[i].id, new T.Box3(q.clone(), q.clone()));
  });
  const pins = new T.Points(
    new T.BufferGeometry().setFromPoints(locations),
    new T.PointsMaterial({ color: 0x1453ca, size: 7, sizeAttenuation: false }),
  );
  pins.userData.ids = sites.map((s) => s.id);
  root.add(pins);
  let gaps = 0;
  const wires = input.wires.filter((w) => {
    const ok = validLocation(w.start) && validLocation(w.end);
    if (!ok) gaps++;
    return ok;
  });
  const build = (w: Wire, coarse: boolean) => paths(w, frame, coarse);
  const record = (id: string, points: T.Vector3[]) => {
    const box = byId.get(id) ?? new T.Box3();
    for (const p of points) box.expandByPoint(p);
    byId.set(id, box);
  };
  const large =
    sites.length > (input.mobile ? 160 : 512) ||
    wires.length > (input.mobile ? 1200 : 4096);
  const blocks = large
    ? new SpatialBlocks(
        root,
        locations,
        wires,
        position,
        build,
        record,
        input.mobile,
      )
    : undefined;
  if (!large)
    for (let i = 0; i < wires.length; i += 256)
      root.add(packLines(wires.slice(i, i + 256), build, false, record));
  for (const w of wires) if (!byId.has(w.id)) gaps++;
  addCrossings(root, input.crosses, position, byId);
  const corridor = new Corridor(wires, large);
  sites.forEach((site, i) => {
    if (site.ground != null && site.coord[2] != null)
      corridor.add(site.id, locations[i], site.ground - site.coord[2]);
  });
  root.add(corridor.object);
  return {
    root,
    origin,
    frame,
    wires,
    blocks,
    mobile: input.mobile,
    pins,
    bounds,
    byId,
    sites,
    locations,
    gaps,
    corridor,
  };
}

function addCrossings(
  root: T.Group,
  crosses: LineInput["crosses"],
  position: (p: Point) => T.Vector3,
  byId: Map<string, T.Box3>,
) {
  if (!crosses.length) return;
  const segments: T.Vector3[] = [],
    ids: string[] = [];
  function add(id: string, pts: T.Vector3[]) {
    let box = byId.get(id);
    if (!box) {
      box = new T.Box3();
      byId.set(id, box);
    }
    for (let i = 1; i < pts.length; i++) {
      segments.push(pts[i - 1], pts[i]);
      ids.push(id);
      box.expandByPoint(pts[i - 1]).expandByPoint(pts[i]);
    }
  }
  for (const cross of crosses) {
    const points = cross.points.filter(validLocation).map(position);
    if (points.length === cross.points.length) add(cross.id, points);
    if (points.length === 1) {
      const q = points[0];
      add(cross.id, [q, q.clone().add(new V(0, 0, 3))]);
    }
  }
  const lines = new T.LineSegments(
    new T.BufferGeometry().setFromPoints(segments),
    new T.LineBasicMaterial({ color: 0x28455e }),
  );
  lines.userData.ids = ids;
  if (segments.length) root.add(lines);
  else {
    lines.geometry.dispose();
    lines.material.dispose();
  }
}

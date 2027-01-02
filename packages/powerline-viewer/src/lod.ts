import { LineSegments2 } from "three/examples/jsm/lines/LineSegments2.js";
import { LineSegmentsGeometry } from "three/examples/jsm/lines/LineSegmentsGeometry.js";
import { LineMaterial } from "three/examples/jsm/lines/LineMaterial.js";
import * as T from "three";
import type { Wire } from "./switch.js";
import { disposeGroup } from "./geometry.js";

type Build = (wire: Wire, coarse: boolean) => T.Vector3[][];
type Block = {
  box: T.Box3;
  indices: number[];
  wires: Wire[];
  far?: T.LineSegments | LineSegments2;
  near?: T.LineSegments | LineSegments2;
};
function cell(p: T.Vector3) {
  return Math.floor(p.x / 1800) + "/" + Math.floor(p.y / 1800);
}
export function packLines(
  wires: Wire[],
  build: Build,
  coarse: boolean,
  onLine?: (id: string, points: T.Vector3[]) => void,
  mobile = false,
) {
  let buffer = new Float32Array(Math.max(6, wires.length * (coarse ? 12 : 96))),
    used = 0;
  const ids: string[] = [],
    ends: number[] = [];
  for (const w of wires) {
    const before = used;
    for (const line of build(w, coarse)) {
      onLine?.(w.id, line);
      const needed = used + 6 * (line.length - 1);
      if (needed > buffer.length) {
        const grown = new Float32Array(Math.max(needed, buffer.length * 2));
        grown.set(buffer);
        buffer = grown;
      }
      for (let i = 1; i < line.length; i++) {
        line[i - 1].toArray(buffer, used);
        line[i].toArray(buffer, used + 3);
        used += 6;
      }
    }
    if (used !== before) {
      ids.push(w.id);
      ends.push(used / 6);
    }
  }
  const positions = buffer.length === used ? buffer : buffer.slice(0, used);
  // Some Android WebViews drop visible GL_LINES on long spans. Expand
  // the same pairs into screen-space strips without changing lane indices.
  const lines =
    mobile && used
      ? new LineSegments2(
          new LineSegmentsGeometry().setPositions(positions),
          new LineMaterial({ color: 0x28455e, linewidth: 1.25, fog: true }),
        )
      : new T.LineSegments(
          new T.BufferGeometry().setAttribute(
            "position",
            new T.BufferAttribute(positions, 3),
          ),
          new T.LineBasicMaterial({ color: 0x28455e }),
        );
  lines.userData.ids = ids;
  lines.userData.ends = Uint32Array.from(ends);
  return lines;
}
export function segmentOwner(ends: Uint32Array | undefined, i: number) {
  if (!ends) return i;
  let lo = 0,
    hi = ends.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (i < ends[mid]) hi = mid;
    else lo = mid + 1;
  }
  return lo;
}
export class SpatialBlocks {
  private blocks: Block[] = [];
  private active = new Set<Block>();
  private limit: number;
  readonly count: number;
  constructor(
    private root: T.Group,
    positions: T.Vector3[],
    wires: Wire[],
    position: (p: Wire["start"]) => T.Vector3,
    private build: Build,
    add: (id: string, p: T.Vector3[]) => void,
    private mobile = false,
  ) {
    this.limit = mobile ? 5 : 12;
    const cells = new Map<string, Block>();
    const get = (p: T.Vector3) => {
      const key = cell(p);
      let b = cells.get(key);
      if (!b || b.wires.length >= 256) {
        b = { indices: [], wires: [], box: new T.Box3() };
        this.blocks.push(b);
        cells.set(key, b);
      }
      return b;
    };
    positions.forEach((p, i) => {
      const b = get(p);
      b.box.expandByPoint(p);
      b.indices.push(i);
    });
    for (const w of wires) {
      const a = position(w.start),
        b = position(w.end),
        block = get(a);
      block.wires.push(w);
      block.box.expandByPoint(a).expandByPoint(b);
    }
    for (const b of this.blocks) {
      b.box.expandByScalar(150);
      if (!b.wires.length) continue;
      b.far = packLines(b.wires, build, true, add, mobile);
      root.add(b.far);
    }
    this.count = this.blocks.length;
  }
  update(camera: T.Camera) {
    this.root.updateWorldMatrix(true, false);
    camera.updateWorldMatrix(true, false);
    const pv = new T.Matrix4()
      .multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse)
      .multiply(this.root.matrixWorld);
    const frustum = new T.Frustum().setFromProjectionMatrix(pv);
    const eye = this.root.worldToLocal(
      camera.getWorldPosition(new T.Vector3()),
    );
    const near = this.blocks
      .filter(
        (b) =>
          frustum.intersectsBox(b.box) && b.box.distanceToPoint(eye) < 5500,
      )
      .sort((a, b) => a.box.distanceToPoint(eye) - b.box.distanceToPoint(eye))
      .slice(0, this.limit);
    const keep = new Set(near);
    for (const b of this.active)
      if (!keep.has(b) && b.near) {
        disposeGroup(b.near);
        b.near = undefined;
        if (b.far) b.far.visible = true;
      }
    this.active = keep;
    // Restore at most one full set of split curves per animation frame.
    const next = near.find((b) => b.far && !b.near);
    if (next) {
      next.near = packLines(
        next.wires,
        this.build,
        false,
        undefined,
        this.mobile,
      );
      next.far!.visible = false;
      this.root.add(next.near);
    }
    return {
      more: near.some((b) => b.far && !b.near),
      indices: near.flatMap((b) => b.indices),
      resident: near.length,
    };
  }
}

export function pickedLineIndex(hit: T.Intersection) {
  if (hit.object instanceof LineSegments2)
    return hit.faceIndex == null
      ? -1
      : segmentOwner(hit.object.userData.ends as Uint32Array, hit.faceIndex);
  if (hit.object instanceof T.LineSegments)
    return segmentOwner(
      hit.object.userData.ends as Uint32Array | undefined,
      (hit.index ?? 0) / 2,
    );
  return hit.index ?? 0;
}

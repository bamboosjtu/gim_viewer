import { residual, type Height } from "./terrain.js";
import * as T from "three";
import type { Wire } from "./switch.js";

type Control = { id: string; origin: T.Vector3; z: number };
const up = new T.Vector3(0, 0, 1);
type Patch = { id: string; radius: number; angle: number };
type Strip = {
  first: Control;
  last: Control;
  mesh?: T.Mesh<T.PlaneGeometry, T.MeshStandardMaterial>;
  batch?: { geo: T.BufferGeometry; offset: number };
};

// Clip the incident strip at the corresponding side of the inspected tower patch.
function edge(site: Control, dir: T.Vector3, sign: number, patch?: Patch) {
  const center = site.origin.clone();
  center.z += site.z;
  const normal = dir.clone().cross(up).multiplyScalar(48);
  if (!patch || patch.id !== site.id) return { center, normal };
  const axis = new T.Vector3(1, 0, 0).applyAxisAngle(up, patch.angle);
  const right = axis.clone().cross(up);
  if (Math.abs(right.dot(dir)) > Math.abs(axis.dot(dir))) axis.copy(right);
  if (axis.dot(dir) < 0) axis.negate();
  center.addScaledVector(axis, patch.radius * sign);
  normal.copy(axis).cross(up).multiplyScalar(patch.radius);
  return { center, normal };
}
function shape(strip: Strip, patch?: Patch, sample?: Height) {
  const { first, last } = strip,
    mesh = strip.mesh!;
  const delta = last.origin.clone().sub(first.origin).setZ(0);
  const geo = mesh.geometry;
  const { widthSegments: cols, heightSegments: rows } = geo.parameters;
  const cut = patch && (first.id === patch.id || last.id === patch.id);
  mesh.visible = !cut || delta.length() > patch.radius;
  if (!mesh.visible) return;
  delta.normalize();
  const start = edge(first, delta, 1, patch),
    end = edge(last, delta, -1, patch);
  const center = new T.Vector3(),
    normal = new T.Vector3(),
    v = new T.Vector3();
  for (let row = 0; row <= rows; row++) {
    const f = row / rows;
    center.lerpVectors(start.center, end.center, f);
    normal.lerpVectors(start.normal, end.normal, f);
    for (let col = 0; col <= cols; col++) {
      v.copy(center).addScaledVector(normal, (col * 2) / cols - 1);
      geo.attributes.position.setXYZ(
        row * (cols + 1) + col,
        v.x,
        v.y,
        v.z + residual(sample, start.center, end.center, v, f),
      );
    }
  }
  geo.attributes.position.needsUpdate = true;
  geo.computeVertexNormals();
  geo.computeBoundingSphere();
}
/** Use confirmed source links only. One surface per physical tower pair. */
export class Corridor {
  readonly object = new T.Group();
  private links = new Map<string, Set<string>>();
  private controls = new Map<string, Control>();

  private patch?: Patch;
  private sample?: Height;
  private area?: string;
  relief(id?: string, sample?: Height) {
    const old = this.area;
    this.area = id;
    this.sample = sample;
    for (const key of new Set([old, id]))
      if (key)
        for (const strip of this.incident.get(key) ?? []) this.draw(strip);
  }
  private forStrip(s: Strip) {
    return this.area === s.first.id || this.area === s.last.id
      ? this.sample
      : undefined;
  }
  height(id: string) {
    const v = this.controls.get(id);
    return v ? v.origin.z + v.z : undefined;
  }
  trace(from: string, to: string) {
    const strip = this.incident
      .get(from)
      ?.find((s) => s.first.id === to || s.last.id === to);
    if (!strip || !strip.mesh?.visible) return [];
    const { geometry: g } = strip.mesh,
      { widthSegments: w, heightSegments: h } = g.parameters;
    const points = Array.from({ length: h + 1 }, (_, i) =>
      new T.Vector3().fromBufferAttribute(
        g.attributes.position,
        i * (w + 1) + w / 2,
      ),
    );
    return strip.first.id === from ? points : points.reverse();
  }

  private incident = new Map<string, Strip[]>();
  inspect(patch?: Patch) {
    if (patch?.id === this.patch?.id) return;
    const old = this.patch;
    this.patch = patch;
    if (old)
      for (const strip of this.incident.get(old.id) ?? []) this.draw(strip);
    if (patch)
      for (const strip of this.incident.get(patch.id) ?? []) this.draw(strip);
  }
  private current = 0;
  mode(mode: number) {
    if (mode === this.current) return;
    this.current = mode;
    this.object.visible = mode !== 2;
    for (const mesh of this.object.children)
      if (mesh instanceof T.Mesh) this.paint(mesh.material as T.Material);
  }
  private paint(material: T.Material) {
    material.transparent = this.current === 1;
    material.opacity = material.transparent ? 0.32 : 1;
    material.depthWrite = !material.transparent;
    material.needsUpdate = true;
  }
  constructor(
    wires: Wire[],
    private large = false,
  ) {
    for (const { from, to, jump } of wires) {
      if (jump || !from || !to || from === to) continue;
      this.connect(from, to);
      this.connect(to, from);
    }
  }
  adjacent(id: string): Iterable<string> {
    return this.links.get(id) ?? [];
  }
  private connect(a: string, b: string) {
    let set = this.links.get(a);
    if (!set) this.links.set(a, (set = new Set()));
    set.add(b);
  }
  add(id: string, origin: T.Vector3, z: number) {
    if (this.controls.has(id)) return;
    const ctl = { id, origin, z };
    this.controls.set(id, ctl);
    for (const other of this.links.get(id) ?? []) {
      const end = this.controls.get(other);
      if (!end) continue;
      const length = origin.distanceTo(end.origin);
      if (length < 1) continue;
      const strip: Strip = { first: ctl, last: end };
      if (this.large) strip.batch = this.allocate(ctl);
      for (const key of [id, other]) {
        let list = this.incident.get(key);
        if (!list) this.incident.set(key, (list = []));
        list.push(strip);
      }
      this.draw(strip);
    }
  }
  private batches = new Map<string, T.BufferGeometry>();
  private material() {
    const m = new T.MeshStandardMaterial({
      color: 0x91ac74,
      side: T.DoubleSide,
      roughness: 1,
    });
    this.paint(m);
    return m;
  }
  private allocate(c: Control) {
    const key =
      Math.floor(c.origin.x / 12000) + "/" + Math.floor(c.origin.y / 12000);
    let geo = this.batches.get(key);
    if (!geo || geo.drawRange.count >= 128 * 6) {
      geo = new T.BufferGeometry();
      geo.setAttribute(
        "position",
        new T.BufferAttribute(new Float32Array(128 * 18), 3),
      );
      geo.setAttribute(
        "normal",
        new T.BufferAttribute(new Float32Array(128 * 18), 3),
      );
      geo.setDrawRange(0, 0);
      this.batches.set(key, geo);
      this.object.add(new T.Mesh(geo, this.material()));
    }
    const offset = geo.drawRange.count;
    geo.setDrawRange(0, offset + 6);
    return { geo, offset };
  }
  private draw(s: Strip) {
    const match = (id?: string) => id === s.first.id || id === s.last.id;
    const detail = !s.batch || match(this.patch?.id) || match(this.area);
    if (s.batch) writeFar(s, detail);
    if (!detail) {
      if (s.mesh) {
        s.mesh.removeFromParent();
        s.mesh.geometry.dispose();
        s.mesh.material.dispose();
        s.mesh = undefined;
      }
      return;
    }
    if (!s.mesh) {
      const length = s.first.origin.distanceTo(s.last.origin);
      const g = new T.PlaneGeometry(
        1,
        1,
        16,
        Math.max(2, Math.min(100, Math.ceil(length / 5))),
      );
      s.mesh = new T.Mesh(g, this.material());
      this.object.add(s.mesh);
    }
    shape(s, this.patch, this.forStrip(s));
  }
}
function writeFar(s: Strip, hidden: boolean) {
  const { geo, offset } = s.batch!;
  const dir = s.last.origin.clone().sub(s.first.origin).setZ(0).normalize();
  const a = edge(s.first, dir, 1),
    b = edge(s.last, dir, -1);
  const p = a.center.clone().sub(a.normal),
    q = a.center.clone().add(a.normal);
  const r = b.center.clone().sub(b.normal),
    t = b.center.clone().add(b.normal);
  const n = q.clone().sub(p).cross(r.clone().sub(p)).normalize();
  const { position, normal } = geo.attributes;
  for (const [i, v] of [p, q, r, r, q, t].entries()) {
    const point = hidden ? p : v;
    position.setXYZ(offset + i, point.x, point.y, point.z);
    normal.setXYZ(offset + i, n.x, n.y, n.z);
  }
  position.needsUpdate = normal.needsUpdate = true;
  if (!geo.boundingSphere) geo.boundingSphere = new T.Sphere();
  for (const pt of [p, q, r, t]) geo.boundingSphere.expandByPoint(pt);
}

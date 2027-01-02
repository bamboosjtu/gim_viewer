import * as T from "three";
import {
  placeGeometrySource,
  type GeometryTemplate,
} from "@gim/gim-sdk/geometry";
import { fitGround, type GroundPoint } from "@gim/powerline-core/spatial.js";
import type { Item } from "./assembly.js";

const mm = new T.Matrix4().makeScale(0.001, 0.001, 0.001);
const axis = new T.Vector3(0, 0, 1);
type Batch = {
  transforms: T.Matrix4[];
  paths: string[];
  bolt?: boolean;
  geometry: T.BufferGeometry;
};
function mesh(template: Extract<GeometryTemplate, { kind: "mesh" }>) {
  const data = template.mesh;
  const g = new T.BufferGeometry();
  g.setAttribute("position", new T.BufferAttribute(data.positions, 3));
  g.setAttribute("normal", new T.BufferAttribute(data.normals, 3));
  if (data.indices) g.setIndex(new T.BufferAttribute(data.indices, 1));
  return g;
}
export function disposeGroup(group: T.Object3D) {
  group.removeFromParent();
  group.traverse((o) => {
    if (o instanceof T.Mesh || o instanceof T.Line || o instanceof T.Points) {
      const geometry = o.geometry as T.BufferGeometry;
      geometry.dispose();
      const material = o.material as T.Material | T.Material[];
      for (const m of Array.isArray(material) ? material : [material])
        m.dispose();
      if (o instanceof T.InstancedMesh) o.dispose();
    }
  });
  group.clear();
}
function rodMatrices(
  positions: Float32Array,
  transform: T.Matrix4,
  batch: Batch,
  path: string,
) {
  const a = new T.Vector3(),
    b = a.clone(),
    d = a.clone(),
    q = new T.Quaternion();
  for (let i = 0; i < positions.length; i += 6) {
    a.fromArray(positions, i).applyMatrix4(transform);
    b.fromArray(positions, i + 3).applyMatrix4(transform);
    d.subVectors(b, a);
    const l = d.length();
    if (!(l > 0 && Number.isFinite(l))) continue;
    const size = Math.min(0.16, l * 0.06);
    q.setFromUnitVectors(axis, d.normalize());
    batch.transforms.push(
      new T.Matrix4().compose(a.lerp(b, 0.5), q, new T.Vector3(size, size, l)),
    );
    batch.paths.push(path);
  }
}
function instances(batch: Batch, color: number) {
  const material = new T.MeshStandardMaterial({
    color,
    side: T.DoubleSide,
    roughness: 0.8,
  });
  const mesh = new T.InstancedMesh(
    batch.geometry,
    material,
    batch.transforms.length,
  );
  mesh.userData.paths = batch.paths;
  batch.transforms.forEach((m, i) => mesh.setMatrixAt(i, m));
  mesh.computeBoundingSphere();
  return mesh;
}
// Preserve each source string as a separate camera target, including strings
// which share a tower anchor but have distinct wire terminals.
export function stringView(ports: T.Vector3[]) {
  if (ports.length < 2 || ports.some((p) => !Number.isFinite(p.lengthSq())))
    return;
  const box = new T.Box3().setFromPoints(ports);
  const size = box.getSize(new T.Vector3());
  const center = box.getCenter(new T.Vector3());
  const sign = center.x < 0 ? -1 : 1;
  const along = ports[1].clone().sub(ports[0]);
  const direction =
    size.z >= Math.max(size.x, size.y)
      ? new T.Vector3(sign * 0.55, -1, 0.14)
      : new T.Vector3(along.y, -along.x, 0).normalize().setZ(0.32);
  if (direction.x * sign < 0) {
    direction.x *= -1;
    direction.y *= -1;
  }
  return {
    center,
    direction: direction.normalize(),
    size: size.length(),
    ports,
  };
}

// A removable diagram, not extra hardware. Only G0 is the origin of this
// string variant. All other terminals come from the same placed source.
export function contactGuide(ports: T.Vector3[]) {
  const group = new T.Group();
  const points = new T.Points(
    new T.BufferGeometry().setFromPoints(ports),
    new T.PointsMaterial({
      color: 0xd45110,
      size: 8,
      sizeAttenuation: false,
      transparent: true,
      depthTest: false,
      depthWrite: false,
    }),
  );
  points.renderOrder = 5;
  group.add(points);
  const segments = ports.slice(1).flatMap((p) => [ports[0], p]);
  const line = new T.LineSegments(
    new T.BufferGeometry().setFromPoints(segments),
    new T.LineDashedMaterial({
      color: 0xd45110,
      dashSize: 0.085,
      gapSize: 0.045,
      transparent: true,
      opacity: 0.78,
      depthTest: false,
      depthWrite: false,
    }),
  );
  line.computeLineDistances();
  line.renderOrder = 4;
  group.add(line);
  return group;
}

type PlacedBatch = ReturnType<typeof placeGeometrySource>;
type PlacedObject = PlacedBatch["objects"][number];
type StringTarget = NonNullable<ReturnType<typeof stringView>>;
function addPorts(
  item: Item,
  o: PlacedObject,
  ports: number[],
  contacts: StringTarget[],
) {
  const anchors: T.Vector3[] = [];
  if (o.analysisToParent)
    for (const port of o.ports) {
      const v = new T.Vector3()
        .fromArray(port.position)
        .applyMatrix4(new T.Matrix4().fromArray(o.analysisToParent))
        .multiplyScalar(0.001);
      ports.push(v.x, v.y, v.z);
      if (port.name === "0") anchors.unshift(v);
      else anchors.push(v);
    }
  if (/^STRING\d+\.STRING\//i.test(item.slot)) {
    const view =
      o.ports.filter((p) => p.name === "0").length === 1
        ? stringView(anchors)
        : undefined;
    if (view) contacts.push(view);
  }
}
function addParts(
  item: Item,
  batch: PlacedBatch,
  o: PlacedObject,
  parts: Map<GeometryTemplate, Batch>,
  rods: Batch,
  controls: GroundPoint[],
) {
  for (const part of o.parts) {
    const tpl = batch.templates.get(part.templateKey);
    if (!tpl) continue;
    const matrix = new T.Matrix4()
      .fromArray(part.localToParent)
      .premultiply(mm);
    if (tpl.kind === "line-segments") {
      rodMatrices(tpl.positions, matrix, rods, item.slot);
      continue;
    }
    let record = parts.get(tpl);
    if (!record) {
      record = {
        geometry: mesh(tpl),
        transforms: [],
        paths: [],
        bolt: item.source.variantKey === "bolt",
      };
      parts.set(tpl, record);
    }
    record.transforms.push(matrix);
    record.paths.push(item.slot);
    const bounds =
      o.range.coverage === "conservative" ? o.range.bounds : undefined;
    if (
      /^BASE/i.test(item.slot) &&
      item.exposure != null &&
      bounds &&
      item.source.format === "stl"
    ) {
      const top = new T.Vector3(0, 0, bounds.max[2]).applyMatrix4(matrix);
      controls.push({
        x: top.x,
        y: top.y,
        z: top.z - item.exposure,
        radius: Math.min(2, bounds.max[0] * 0.001 + 0.2),
      });
    }
  }
}
export function makeTower(id: string, items: Item[]) {
  const group = new T.Group(),
    parts = new Map<GeometryTemplate, Batch>();
  const rods: Batch = {
    transforms: [],
    paths: [],
    geometry: new T.BoxGeometry(),
  };
  const controls: GroundPoint[] = [],
    ports: number[] = [];
  let skipped = 0;
  const contacts: StringTarget[] = [];
  for (const item of items) {
    const batch = placeGeometrySource(item.source, [
      {
        rootOccurrence: id,
        assemblyPath: item.slot,
        referencePath: item.path,
        localToParent: item.matrix,
      },
    ]);
    if (
      /^BASE/i.test(item.slot) &&
      item.exposure != null &&
      item.source.format === "line-mod" &&
      item.source.variantKey !== "bolt" &&
      batch.objects.some((o) => o.parts.length)
    ) {
      const [x, y, z] = item.matrix.slice(12, 15).map((v) => v * 0.001);
      controls.push({ x, y, z: z - item.exposure, radius: 0.4 });
    }
    for (const o of batch.objects) {
      addPorts(item, o, ports, contacts);
      if (o.availability === "partial" || o.availability === "unavailable")
        skipped++;
      addParts(item, batch, o, parts, rods, controls);
    }
  }
  if (rods.transforms.length) group.add(instances(rods, 0x506079));
  else rods.geometry.dispose();
  const foundations: T.MeshStandardMaterial[] = [];
  let hasBolts = false;
  for (const p of parts.values()) {
    const base = /^BASE/i.test(p.paths[0]);
    const part = instances(p, p.bolt ? 0x744523 : base ? 0xc5b393 : 0x8498a6);
    if (p.bolt) hasBolts = true;
    else if (base) foundations.push(part.material);
    group.add(part);
  }
  if (ports.length)
    group.add(
      new T.Points(
        new T.BufferGeometry().setAttribute(
          "position",
          new T.Float32BufferAttribute(ports, 3),
        ),
        new T.PointsMaterial({
          color: 0x008c91,
          size: 4,
          sizeAttenuation: false,
        }),
      ),
    );
  const inspect = foundationView(hasBolts ? foundations : []);
  return { group, controls, skipped, contacts, inspect };
}

// Keep anchors opaque. Change only the selected tower's concrete on a
// crossing of the local ground level, without rebuilding its geometry.
function foundationView(materials: T.MeshStandardMaterial[]) {
  let underground = false;
  return (below: boolean) => {
    if (below === underground) return;
    underground = below;
    for (const material of materials) {
      material.transparent = below;
      material.depthWrite = !below;
      material.opacity = below ? 0.26 : 1;
      material.needsUpdate = true;
    }
  };
}

export function makeGround(controls: GroundPoint[]) {
  if (controls.length < 3 && controls.length !== 1) return;
  const r = Math.max(48, ...controls.map((p) => Math.hypot(p.x, p.y) + 6));
  if (r > 500 || controls.some((p) => !Number.isFinite(p.z) || p.radius < 0))
    return;
  const samples = Array.from({ length: 65 }, (_, i) => r * (i / 32 - 1));
  const grid = (k: "x" | "y") =>
    Array.from(
      new Set([
        ...samples,
        ...controls.flatMap((p) => [p[k] - p.radius, p[k], p[k] + p.radius]),
      ]),
    ).sort((a, b) => a - b);
  const xs = grid("x"),
    ys = grid("y");
  const geo = new T.PlaneGeometry(1, 1, xs.length - 1, ys.length - 1);
  geo.userData.radius = r;
  const center = controls.find((c) => c.radius === 0)?.z;
  function elevation(x: number, y: number) {
    const h = fitGround(x, y, controls)!;
    if (center == null) return h;
    const fade = Math.min(1, (r - Math.max(Math.abs(x), Math.abs(y))) / 5);
    return center + (h - center) * fade;
  }
  // A subtle contact shade at the measured pads makes relative exposure
  // legible on hosts with ambient lighting and no shadow maps.
  const shades: number[] = [];
  const tint = new T.Color();
  ys.reverse().forEach((y, i) =>
    xs.forEach((x, j) => {
      const z = elevation(x, y);
      geo.attributes.position.setXYZ(i * xs.length + j, x, y, z);
      let shade = 1;
      for (const pad of controls)
        if (pad.radius > 0) {
          const d = Math.hypot(x - pad.x, y - pad.y) / pad.radius;
          shade = Math.min(shade, 1 - 0.53 * Math.exp(-0.48 * d * d));
        }
      const relief = center == null ? 0 : Math.tanh((z - center) / 2);
      tint
        .setRGB(1 + 0.22 * relief, 1 + 0.12 * relief, 1 - 0.05 * relief)
        .multiplyScalar(shade);
      shades.push(tint.r, tint.g, tint.b);
    }),
  );
  geo.setAttribute("color", new T.Float32BufferAttribute(shades, 3));
  geo.computeVertexNormals();
  return new T.Mesh(
    geo,
    new T.MeshStandardMaterial({
      color: 0x91ac74,
      vertexColors: true,
      side: T.FrontSide,
    }),
  );
}

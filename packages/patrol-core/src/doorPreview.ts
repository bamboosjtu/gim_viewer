import { doorFrame } from "./doorFrame.js";
import { Box3, BoxGeometry, Matrix4, Vector3 } from "three";
import type { PatrolMeshPart, PatrolDoorMesh } from "./doorMesh.js";
import type { MappedDoorLeaf } from "./mappedDoorLeaves.js";

const toSource = new Matrix4().makeRotationX(Math.PI / 2);
const toIfc = toSource.clone().invert();
const cube = new BoxGeometry(1, 1, 1);
const vertices = new Float32Array(cube.attributes.position.count * 6);
for (let i = 0; i < cube.attributes.position.count; i++) {
  new Vector3()
    .fromBufferAttribute(cube.attributes.position, i)
    .toArray(vertices, i * 6);
  new Vector3()
    .fromBufferAttribute(cube.attributes.normal, i)
    .toArray(vertices, i * 6 + 3);
}
const indices = Uint32Array.from(cube.index!.array);

export function proxyDoorLabel(label: string) {
  return (
    !/门洞|门框|柜门|箱门|\b(?:cabinet|opening|frame)\b/i.test(label) &&
    /建筑门定位|^(?:建筑)?(?:木门|防火门|钢门|卷帘门|平开门|门)(?:定位)?$|\b(?:door|PBArchDoor)\b/i.test(
      label.trim(),
    )
  );
}

function previewBox(
  center: Vector3,
  size: Vector3,
  color: number[],
): PatrolMeshPart {
  const pose = new Matrix4()
    .makeScale(size.x, size.y, size.z)
    .setPosition(center);
  return {
    vertices,
    indices,
    matrix: toIfc.clone().multiply(pose).toArray(),
    color,
  };
}

function doorDimensions(box: Box3, ifcType: string) {
  const mid = box.getCenter(new Vector3()),
    span = box.getSize(new Vector3());
  const along = span.x >= span.y ? "x" : "y",
    across = along === "x" ? "y" : "x";
  const width = span[along],
    depth = span[across],
    height = span.z;
  if (!(width > 0 && height > 0.06)) return;
  if (
    ifcType === "IFCBUILDINGELEMENTPROXY" &&
    (width < 0.55 ||
      width > 8 ||
      height < 1.6 ||
      height > 6 ||
      depth > 0.5 ||
      depth / width >= 0.35)
  )
    return;
  return { box, mid, along, across, width, depth, height } as const;
}

type LocalFrame = NonNullable<ReturnType<typeof doorFrame>>;
function placeDoorPreview<T extends PatrolDoorMesh>(
  raw: T,
  frame: LocalFrame,
  parts: PatrolMeshPart[],
  leaves: MappedDoorLeaf[],
) {
  for (const part of parts)
    part.matrix = frame.toIfc
      .clone()
      .multiply(new Matrix4().fromArray(part.matrix))
      .toArray();
  const world = (xyz: number[]) =>
    new Vector3().fromArray(xyz).applyMatrix4(frame.rotation).toArray();
  const span = frame.bounds.getSize(new Vector3());
  const along = span.x >= span.y ? "x" : "y",
    across = along === "x" ? "y" : "x";
  const start = frame.bounds.getCenter(new Vector3()).setZ(frame.bounds.min.z);
  const end = start.clone();
  start[along] = frame.bounds.min[along];
  end[along] = frame.bounds.max[along];
  const opening = {
    start: world(start.toArray()),
    end: world(end.toArray()),
    depth: span[across],
  };
  for (const leaf of leaves) {
    const motion = leaf.motion;
    motion.hingePosition = world(motion.hingePosition);
    motion.closedTip = world(motion.closedTip);
    if (motion.openingCenter)
      motion.openingCenter = world(motion.openingCenter);
    const box = new Box3(
      new Vector3().fromArray(leaf.bounds),
      new Vector3().fromArray(leaf.bounds, 3),
    ).applyMatrix4(frame.rotation);
    leaf.bounds = [...box.min.toArray(), ...box.max.toArray()];
    leaf.opening = opening;
  }
  return { mesh: { ...raw, parts }, leaves };
}

/** Blender builds ordinary doors from the bounds of this IFC product, even if its body is one mesh. */
export function buildDoorPreview<T extends PatrolDoorMesh>(
  raw: T,
  label: string,
  fileCenter: Vector3,
) {
  const frame = doorFrame(raw.parts);
  if (!frame) return;
  const dimensions = doorDimensions(frame.bounds, raw.ifcType);
  const localCenter = fileCenter.clone().applyMatrix4(frame.inverse);
  if (!dimensions) return;
  const { box, mid, along, across, width, depth, height } = dimensions;
  const roll = label.includes("卷帘"),
    double = !roll && (width > 1.15 || label.includes("双"));
  const leafWidth = roll ? width - 0.04 : width / (double ? 2 : 1);
  const parts: PatrolMeshPart[] = [],
    leaves: MappedDoorLeaf[] = [];
  const color = raw.parts.reduce((a, b) =>
    a.indices.length >= b.indices.length ? a : b,
  ).color;
  const oriented = (w: number, t: number, h: number) =>
    along === "x" ? new Vector3(w, t, h) : new Vector3(t, w, h);
  const add = (c: Vector3, w: number, t: number, h: number, col = color) =>
    parts.push(previewBox(c, oriented(w, t, h), col)) - 1;
  const paint = [198 / 255, 198 / 255, 190 / 255, 1];
  for (const side of [-1, 1]) {
    const post = mid.clone();
    post[along] += (side * (width + 0.09)) / 2;
    add(post, 0.09, 0.22, height, paint);
  }
  add(mid.clone().setZ(box.max.z + 0.05), width + 0.18, 0.22, 0.1, paint);
  function addLeaf(side: number) {
    const hinge = mid.clone().setZ(box.min.z);
    if (!roll) hinge[along] += (side * width) / 2;
    const c = mid.clone();
    if (!roll) c[along] = hinge[along] - (side * leafWidth) / 2;
    const thickness = roll
      ? Math.max(0.04, depth)
      : Math.min(0.08, Math.max(0.04, depth));
    const leafParts = [
      add(c, leafWidth, thickness, roll ? height - 0.06 : height - 0.02),
    ];
    if (!roll && leafWidth > 1) {
      const h = Math.min(0.28, height * 0.18),
        bar = c.clone().setZ(box.min.z + 0.01 + h / 2);
      bar[along] = hinge[along] - side * (leafWidth * 0.82 + 0.0175);
      bar[across] += ((along === "x" ? -side : side) * (thickness + 0.035)) / 2;
      leafParts.push(add(bar, 0.035, 0.035, h));
    }
    const extent = new Box3().setFromCenterAndSize(
      c,
      oriented(leafWidth, thickness, height),
    );
    const tip = hinge.clone();
    tip[along] -= side * leafWidth;
    const inward = Math.sign(localCenter[across] - mid[across]) || 1;
    leaves.push({
      parts: leafParts,
      bounds: [...extent.min.toArray(), ...extent.max.toArray()],
      motion: {
        kind: roll ? "rollup" : "swing",
        assembly: "door",
        openingCenter: mid.toArray(),
        sourceId: "",
        leafRepresentationId: String(leafParts[0]),
        hingePosition: hinge.toArray(),
        closedTip: tip.toArray(),
        hingeAxis: [0, 0, 1],
        radius: leafWidth,
        closedAngle: 0,
        openAngle: roll
          ? 1
          : ((along === "x" ? -side : side) * inward * Math.PI) / 2,
        ...(roll ? { travel: (height - 0.06) * 0.92 } : {}),
        evidence: ["patrol-door-preview"],
      },
    });
  }
  for (const side of double ? [-1, 1] : [1]) addLeaf(side);
  return placeDoorPreview(raw, frame, parts, leaves);
}

export function buildGatePreview<T extends PatrolDoorMesh>(raw: T) {
  const frame = doorFrame(raw.parts);
  if (!frame) return;
  const box = frame.bounds,
    size = box.getSize(new Vector3());
  const along = size.x > size.y ? "x" : "y",
    across = along === "x" ? "y" : "x";
  const width = size[along] / 2 - 0.25,
    height = size.z;
  if (width <= 0.08 || height <= 0.1) return;
  const parts: PatrolMeshPart[] = [],
    leaves: MappedDoorLeaf[] = [];
  for (const side of [-1, 1]) {
    const hinge = box.min.clone();
    hinge[along] = side < 0 ? box.min[along] + 0.25 : box.max[along] - 0.25;
    hinge[across] += 0.35;
    const tip = hinge.clone();
    tip[along] -= side * width;
    const bounds = new Box3(),
      members: number[] = [];
    const add = (u: number, z: number, w: number, t: number, h: number) => {
      const center = hinge.clone();
      center[along] -= side * (u + w / 2);
      center[across] += ((along === "x" ? -side : side) * t) / 2;
      center.z += z + h / 2;
      const span = along === "x" ? new Vector3(w, t, h) : new Vector3(t, w, h);
      bounds.union(new Box3().setFromCenterAndSize(center, span));
      members.push(
        parts.push(previewBox(center, span, raw.parts[0].color)) - 1,
      );
    };
    add(0, 0, width, 0.08, 0.1);
    add(0, height - 0.1, width, 0.08, 0.1);
    add(0, 0, 0.08, 0.08, height);
    add(width - 0.08, 0, 0.08, 0.08, height);
    for (const z of [0.3, 0.62]) add(0, height * z, width, 0.064, 0.06);
    for (let i = 1; i < 7; i++) add((width * i) / 7, 0, 0.045, 0.06, height);
    leaves.push({
      parts: members,
      bounds: [...bounds.min.toArray(), ...bounds.max.toArray()],
      motion: {
        sourceId: "",
        assembly: "gate",
        openingCenter: box.getCenter(new Vector3()).toArray(),
        leafRepresentationId: String(members[0]),
        hingePosition: hinge.toArray(),
        closedTip: tip.toArray(),
        hingeAxis: [0, 0, 1],
        radius: width,
        closedAngle: 0,
        openAngle: Math.PI / 2,
        evidence: ["paired-swing-gate", "preview-swing"],
      },
    });
  }
  return placeDoorPreview(raw, frame, parts, leaves);
}

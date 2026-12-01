import * as THREE from "three";
import type { SourceGeometryOccurrence, MeshData } from "@gim/gim-sdk/geometry";
import type { DevTemplate } from "../geometry/devTemplate";
import type { GeometryIdentity } from "./sceneBinding";

const defaultColor = 0x8c9eaa;
const highlight = new THREE.Color(0xffae33);
const zero = new THREE.Matrix4().makeScale(0, 0, 0);
type DrawMesh = THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>;
interface Placement {
  identity: GeometryIdentity;
  matrix: THREE.Matrix4;
}
interface DrawRow {
  mesh: DrawMesh;
  placements: Placement[];
  baseColor: THREE.Color;
  visible: boolean[];
}

function localGeometry(data: MeshData) {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute(
    "position",
    new THREE.BufferAttribute(data.positions, 3),
  );
  geometry.setAttribute("normal", new THREE.BufferAttribute(data.normals, 3));
  if (data.indices)
    geometry.setIndex(new THREE.BufferAttribute(data.indices, 1));
  geometry.computeBoundingBox();
  return geometry;
}
function canInstance(m: THREE.Matrix4) {
  if (m.determinant() <= 0) return false;
  const x = new THREE.Vector3(),
    y = new THREE.Vector3(),
    z = new THREE.Vector3();
  m.extractBasis(x, y, z);
  x.normalize();
  y.normalize();
  z.normalize();
  return (
    Math.max(Math.abs(x.dot(y)), Math.abs(x.dot(z)), Math.abs(y.dot(z))) < 1e-5
  );
}
function prepareClusters(
  template: DevTemplate,
  roots: SourceGeometryOccurrence[],
) {
  const clusters = new Map<
    string,
    {
      meshKey: string;
      color: number;
      instance: boolean;
      placements: Placement[];
    }
  >();
  for (const root of roots) {
    const transform = new THREE.Matrix4().fromArray(root.placementMatrix);
    for (const part of template.parts) {
      const matrix = new THREE.Matrix4()
        .fromArray(part.matrix)
        .premultiply(transform);
      const instance = canInstance(matrix),
        color = part.color ?? defaultColor;
      const key = JSON.stringify([
        part.meshKey,
        color,
        instance ? null : clusters.size,
      ]);
      const bucket = clusters.get(key) ?? {
        meshKey: part.meshKey,
        color,
        instance,
        placements: [],
      };
      bucket.placements.push({
        identity: { root: root.id, assembly: part.assemblyPath },
        matrix,
      });
      clusters.set(key, bucket);
    }
  }
  return clusters;
}

export class DevDrawGroup {
  readonly object = new THREE.Group();
  readonly bounds = new THREE.Box3();
  readonly meshCount: number;
  private readonly resources = new Map<string, THREE.BufferGeometry>();
  private readonly rows = new Map<THREE.Object3D, DrawRow>();
  constructor(template: DevTemplate, roots: SourceGeometryOccurrence[]) {
    const clusters = prepareClusters(template, roots);
    for (const row of clusters.values()) this.add(row, template);
    this.meshCount = this.rows.size;
  }
  private add(
    row: ReturnType<typeof prepareClusters> extends Map<string, infer T>
      ? T
      : never,
    template: DevTemplate,
  ) {
    let geometry = this.resources.get(row.meshKey);
    if (!geometry) {
      geometry = localGeometry(template.meshes.get(row.meshKey)!);
      this.resources.set(row.meshKey, geometry);
    }
    const mat = new THREE.MeshStandardMaterial({
      side: THREE.DoubleSide,
      color: row.instance && row.placements.length > 1 ? 0xffffff : row.color,
    });
    const baseColor = new THREE.Color(row.color);
    const mesh =
      row.instance && row.placements.length > 1
        ? new THREE.InstancedMesh(geometry, mat, row.placements.length)
        : new THREE.Mesh(geometry, mat);
    const visible = row.placements.map(() => true);
    const box = new THREE.Box3();
    row.placements.forEach(({ matrix }, index) => {
      if (mesh instanceof THREE.InstancedMesh) {
        mesh.setMatrixAt(index, matrix);
        mesh.setColorAt(index, baseColor);
      } else {
        mesh.matrixAutoUpdate = false;
        mesh.matrix.copy(matrix);
      }
      this.bounds.union(box.copy(geometry.boundingBox!).applyMatrix4(matrix));
    });
    if (mesh instanceof THREE.InstancedMesh) mesh.computeBoundingSphere();
    this.rows.set(mesh, {
      mesh,
      placements: row.placements,
      baseColor,
      visible,
    });
    this.object.add(mesh);
  }
  update(matches: (identity: GeometryIdentity) => boolean, isolated: boolean) {
    for (const { mesh, placements, baseColor, visible } of this.rows.values()) {
      placements.forEach(({ identity, matrix }, index) => {
        const selected = matches(identity);
        visible[index] = !isolated || selected;
        if (mesh instanceof THREE.InstancedMesh) {
          mesh.setMatrixAt(index, visible[index] ? matrix : zero);
          mesh.setColorAt(index, selected ? highlight : baseColor);
        } else {
          mesh.visible = visible[index];
          mesh.material.color.copy(selected ? highlight : baseColor);
        }
      });
      if (mesh instanceof THREE.InstancedMesh) {
        mesh.visible = visible.some(Boolean);
        mesh.instanceMatrix.needsUpdate = true;
        if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
      }
    }
  }
  selectedBounds(
    test: (identity: GeometryIdentity) => boolean,
    out: THREE.Box3,
  ) {
    const matrix = new THREE.Matrix4(),
      box = new THREE.Box3();
    this.object.updateWorldMatrix(true, false);
    for (const { mesh, placements } of this.rows.values())
      for (const part of placements) {
        if (!test(part.identity)) continue;
        matrix.multiplyMatrices(this.object.matrixWorld, part.matrix);
        out.union(box.copy(mesh.geometry.boundingBox!).applyMatrix4(matrix));
      }
  }
  pick(ray: THREE.Raycaster) {
    if (
      !ray.ray.intersectsBox(
        this.bounds.clone().applyMatrix4(this.object.matrixWorld),
      )
    )
      return;
    for (const hit of ray.intersectObjects(this.object.children, false)) {
      const row = this.rows.get(hit.object),
        index = hit.instanceId ?? 0;
      if (row?.visible[index])
        return {
          identity: row.placements[index].identity,
          distance: hit.distance,
        };
    }
  }
  dispose() {
    this.object.removeFromParent();
    for (const { mesh } of this.rows.values()) {
      mesh.material.dispose();
      if (mesh instanceof THREE.InstancedMesh) mesh.dispose();
    }
    for (const mesh of this.resources.values()) mesh.dispose();
    this.object.clear();
    this.resources.clear();
    this.rows.clear();
  }
}

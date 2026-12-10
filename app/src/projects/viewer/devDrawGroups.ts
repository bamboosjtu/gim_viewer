import * as THREE from "three";
import { stationColorMode } from "@gim/gim-primitives/geometry/stationPalette.js";
import { freezeContainerLocalMatrix } from "@gim/gim-primitives/geometry/renderDemand.js";
import type { SourceGeometryOccurrence, MeshData } from "@gim/gim-sdk/geometry";
import type { DevTemplate } from "../geometry/devTemplate";
import type { GeometryIdentity } from "./sceneBinding";
import { DevBatch, type DevCluster, type DevPlacement } from "./devBatch";

const defaultColor = 0x8c9eaa;
const highlight = new THREE.Color(0xffae33);
const zero = new THREE.Matrix4().makeScale(0, 0, 0);
const reflectX = new THREE.Matrix4().makeScale(-1, 1, 1);
const reversedCornerOffset = [0, 3, -3] as const;
type DrawMesh = THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>;
interface DrawRow {
  mesh: DrawMesh;
  placements: DevPlacement[];
  baseColor: THREE.Color;
  visible: boolean[];
}

function reflectedVectors(input: Float32Array, indexed: boolean) {
  const output = new Float32Array(input.length);
  for (let i = 0; i < input.length; i += 3) {
    // For triangle soup reverse the winding together with the corner normals.
    const offset = indexed ? i : i + reversedCornerOffset[(i / 3) % 3];
    output[i] = -input[offset];
    output[i + 1] = input[offset + 1];
    output[i + 2] = input[offset + 2];
  }
  return output;
}
function localGeometry(data: MeshData, reflected: boolean) {
  const geometry = new THREE.BufferGeometry();
  const vectors = (array: Float32Array) =>
    reflected ? reflectedVectors(array, !!data.indices) : array;
  geometry.setAttribute(
    "position",
    new THREE.BufferAttribute(vectors(data.positions), 3),
  );
  geometry.setAttribute(
    "normal",
    new THREE.BufferAttribute(vectors(data.normals), 3),
  );
  if (data.indices) {
    const indices = reflected ? data.indices.slice() : data.indices;
    if (reflected) {
      for (let i = 0; i < indices.length; i += 3) {
        const second = indices[i + 1];
        indices[i + 1] = indices[i + 2];
        indices[i + 2] = second;
      }
    }
    geometry.setIndex(new THREE.BufferAttribute(indices, 1));
  }
  geometry.computeBoundingBox();
  return geometry;
}
export function canInstance(m: THREE.Matrix4) {
  return m.determinant() > 0 && orthogonalBasis(m);
}
function orthogonalBasis(m: THREE.Matrix4) {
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
  const clusters = new Map<string, DevCluster>();
  const standard = stationColorMode() === "standard";
  for (const root of roots) {
    const transform = new THREE.Matrix4().fromArray(root.placementMatrix);
    for (const part of template.parts) {
      const matrix = new THREE.Matrix4()
        .fromArray(part.matrix)
        .premultiply(transform);
      const determinant = matrix.determinant();
      const instance = determinant !== 0 && orthogonalBasis(matrix);
      const paint = standard ? part.standardPaint : undefined;
      const color = paint?.hex ?? part.color ?? defaultColor;
      const opacity = paint?.opacity ?? part.opacity ?? 1;
      const reflected = instance && determinant < 0;
      // M p = (M R)(R p). Three's batching supports the positive placement M R.
      if (reflected) matrix.multiply(reflectX);
      const meshKey = reflected ? "\0mirror\0" + part.meshKey : part.meshKey;
      const key = JSON.stringify([
        meshKey,
        color,
        opacity,
        instance ? null : clusters.size,
      ]);
      const bucket = clusters.get(key) ?? {
        meshKey,
        ...(reflected ? { reflectedSource: part.meshKey } : {}),
        color,
        opacity,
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
  readonly rootBounds = new Map<string, THREE.Box3>();
  private includeRoot = (key: string, box: THREE.Box3) => {
    const current = this.rootBounds.get(key);
    if (current) current.union(box);
    else this.rootBounds.set(key, box.clone());
  };
  readonly meshCount: number;
  private readonly resources = new Map<string, THREE.BufferGeometry>();
  private readonly rows = new Map<THREE.Object3D, DrawRow>();
  private readonly batches = new Map<THREE.Object3D, DevBatch>();
  constructor(
    template:
      DevTemplate | { meshes: Map<string, MeshData>; clusters: DevCluster[] },
    roots: SourceGeometryOccurrence[],
    maxTextureSize = 2048,
  ) {
    try {
      this.build(template, roots, maxTextureSize);
    } catch (error) {
      this.dispose();
      throw error;
    }
    this.meshCount = this.rows.size + this.batches.size;
  }
  private build(
    template:
      DevTemplate | { meshes: Map<string, MeshData>; clusters: DevCluster[] },
    roots: SourceGeometryOccurrence[],
    maxTextureSize: number,
  ) {
    const clusters =
      "clusters" in template
        ? template.clusters
        : prepareClusters(template, roots).values();
    const batchable = new Map<string, DevCluster[]>();
    for (const row of clusters) {
      if (!this.resources.has(row.meshKey))
        this.resources.set(
          row.meshKey,
          localGeometry(
            template.meshes.get(row.reflectedSource ?? row.meshKey)!,
            row.reflectedSource !== undefined,
          ),
        );
      if (!row.instance) this.add(row);
      else {
        const key = JSON.stringify([
          !!this.resources.get(row.meshKey)!.index,
          row.opacity ?? 1,
        ]);
        const rows = batchable.get(key) ?? [];
        rows.push(row);
        batchable.set(key, rows);
      }
    }
    for (const rows of batchable.values()) {
      if (!rows.length) continue;
      const count = rows.reduce((n, r) => n + r.placements.length, 0);
      if (
        rows.length === 1 ||
        Math.ceil(Math.sqrt(count * 4) / 4) * 4 > maxTextureSize
      ) {
        for (const row of rows) this.add(row);
      } else {
        const batch = new DevBatch(rows, this.resources, this.includeRoot);
        this.bounds.union(batch.bounds);
        this.batches.set(batch.mesh, batch);
        this.object.add(batch.mesh);
      }
    }
    // BatchedMesh owns its packed attributes. Only conventional draws still need
    // their original arrays (including general affine placements).
    const retained = new Set(
      Array.from(this.rows.values(), (r) => r.mesh.geometry),
    );
    for (const [key, geometry] of this.resources)
      if (!retained.has(geometry)) {
        geometry.dispose();
        this.resources.delete(key);
      }
  }
  freezePlacement() {
    freezeContainerLocalMatrix(this.object);
    for (const child of this.object.children) freezeContainerLocalMatrix(child);
  }
  private add(row: DevCluster) {
    const geometry = this.resources.get(row.meshKey)!;
    const mat = new THREE.MeshStandardMaterial({
      opacity: row.opacity ?? 1,
      transparent: (row.opacity ?? 1) < 1,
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
    row.placements.forEach(({ matrix, identity }, index) => {
      if (mesh instanceof THREE.InstancedMesh) {
        mesh.setMatrixAt(index, matrix);
        mesh.setColorAt(index, baseColor);
      } else {
        mesh.matrixAutoUpdate = false;
        mesh.matrix.copy(matrix);
      }
      box.copy(geometry.boundingBox!).applyMatrix4(matrix);
      this.bounds.union(box);
      this.includeRoot(identity.root, box);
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
  update(
    matches: (identity: GeometryIdentity) => boolean,
    isolated: boolean,
    shown: (root: string) => boolean = () => true,
  ) {
    for (const batch of this.batches.values())
      batch.update(matches, isolated, highlight, shown);
    for (const { mesh, placements, baseColor, visible } of this.rows.values()) {
      placements.forEach(({ identity, matrix }, index) => {
        const selected = matches(identity);
        visible[index] = shown(identity.root) && (!isolated || selected);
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
    for (const batch of this.batches.values()) batch.selectedBounds(test, out);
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
      const batched =
        hit.batchId == null
          ? undefined
          : this.batches.get(hit.object)?.identity(hit.batchId);
      if (batched) return { identity: batched, distance: hit.distance };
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
    for (const batch of this.batches.values()) batch.dispose();
    this.batches.clear();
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

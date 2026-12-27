import * as THREE from "three";
import type { GeometryIdentity } from "./sceneBinding";

export interface DevPlacement {
  identity: GeometryIdentity;
  matrix: THREE.Matrix4;
}
export interface DevCluster {
  /** Original template mesh for a reflected drawing variant. */
  reflectedSource?: string;
  opacity?: number;
  meshKey: string;
  color: number;
  instance: boolean;
  placements: DevPlacement[];
}

// Scratch only; no camera or scene state survives the containment test.
const clip = new THREE.Matrix4();
const frustum = new THREE.Frustum();

function containsBatch(camera: THREE.Camera, mesh: THREE.BatchedMesh) {
  const sphere = mesh.boundingSphere;
  if (!sphere || sphere.isEmpty() || camera instanceof THREE.ArrayCamera)
    return false;
  clip
    .multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse)
    .multiply(mesh.matrixWorld);
  frustum.setFromProjectionMatrix(
    clip,
    camera.coordinateSystem,
    camera.reversedDepth,
  );
  for (const plane of frustum.planes) {
    if (!(plane.distanceToPoint(sphere.center) > sphere.radius)) return false;
  }
  return true;
}

class StaticBatch extends THREE.BatchedMesh {
  override onBeforeRender(
    ...args: Parameters<THREE.BatchedMesh["onBeforeRender"]>
  ) {
    const inside = containsBatch(args[2], this);
    // After clipping, Three must rebuild the full list once. On subsequent
    // interior frames it still updates the list when instance visibility changes.
    if (!inside) this.perObjectFrustumCulled = true;
    super.onBeforeRender(...args);
    this.perObjectFrustumCulled = !inside;
  }
}

/** A template shares GL storage across its compatible parts. Keep the exact
 * occurrence and assembly address for each Three batch instance. */
export class DevBatch {
  readonly mesh: THREE.BatchedMesh;
  readonly bounds = new THREE.Box3();
  private readonly material = new THREE.MeshStandardMaterial({
    side: THREE.DoubleSide,
  });
  private readonly parts: Array<
    DevPlacement & { color: THREE.Color; box: THREE.Box3 }
  > = [];

  constructor(
    clusters: DevCluster[],
    geometries: ReadonlyMap<string, THREE.BufferGeometry>,
    placed: (root: string, box: THREE.Box3) => void,
  ) {
    this.material.opacity = clusters[0].opacity ?? 1;
    this.material.transparent = this.material.opacity < 1;
    const keys = new Set(clusters.map((row) => row.meshKey));
    let vertices = 0,
      indices = 0;
    for (const key of keys) {
      const geometry = geometries.get(key)!;
      vertices += geometry.getAttribute("position").count;
      indices += geometry.index?.count ?? 0;
    }
    this.mesh = new StaticBatch(
      clusters.reduce((n, r) => n + r.placements.length, 0),
      vertices,
      indices,
      this.material,
    );
    this.mesh.sortObjects = false;
    const ids = new Map<string, number>();
    try {
      for (const key of keys)
        ids.set(key, this.mesh.addGeometry(geometries.get(key)!));
      const box = new THREE.Box3();
      for (const row of clusters) {
        const local = geometries.get(row.meshKey)!.boundingBox!,
          color = new THREE.Color(row.color);
        for (const part of row.placements) {
          const id = this.mesh.addInstance(ids.get(row.meshKey)!);
          this.parts[id] = { ...part, color, box: local };
          this.mesh.setMatrixAt(id, part.matrix);
          this.mesh.setColorAt(id, color);
          box.copy(local).applyMatrix4(part.matrix);
          this.bounds.union(box);
          placed(part.identity.root, box);
        }
      }
      this.mesh.boundingBox = this.bounds.clone();
      this.mesh.boundingSphere = this.bounds.getBoundingSphere(
        new THREE.Sphere(),
      );
    } catch (error) {
      this.dispose();
      throw error;
    }
  }
  update(
    matches: (identity: GeometryIdentity) => boolean,
    isolated: boolean,
    highlight: THREE.Color,
    shown: (root: string) => boolean,
  ) {
    this.parts.forEach((part, id) => {
      const selected = matches(part.identity);
      this.mesh.setVisibleAt(
        id,
        shown(part.identity.root) && (!isolated || selected),
      );
      this.mesh.setColorAt(id, selected ? highlight : part.color);
    });
  }
  selectedBounds(
    matches: (identity: GeometryIdentity) => boolean,
    bounds: THREE.Box3,
  ) {
    this.mesh.updateWorldMatrix(true, false);
    const box = new THREE.Box3(),
      world = new THREE.Matrix4();
    for (const part of this.parts)
      if (matches(part.identity))
        bounds.union(
          box
            .copy(part.box)
            .applyMatrix4(
              world.multiplyMatrices(this.mesh.matrixWorld, part.matrix),
            ),
        );
  }
  identity(id: number) {
    return this.parts[id]?.identity;
  }
  dispose() {
    this.mesh.dispose();
    this.material.dispose();
  }
}

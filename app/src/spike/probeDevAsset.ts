import * as THREE from "three";
import type { ProbeAsset } from "./probeScene";
import { loadDevProbe } from "./devProbe";
import type { DevProbePart } from "./devProbeTypes";

type DevMesh = THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>;

class DevMeshes {
  readonly meshes: DevMesh[] = [];
  readonly group = new THREE.Group();
  private readonly geometries = new Map<number, THREE.BufferGeometry>();
  private readonly materials = new Map<number, THREE.MeshStandardMaterial>();
  private selected?: { mesh: DevMesh; original: THREE.MeshStandardMaterial };
  private highlight?: THREE.MeshStandardMaterial;

  constructor() {
    this.group.rotation.x = -Math.PI / 2;
    this.group.scale.setScalar(0.001);
  }

  add(part: DevProbePart) {
    let geometry = this.geometries.get(part.templateId);
    if (!geometry) {
      geometry = new THREE.BufferGeometry();
      this.geometries.set(part.templateId, geometry);
      geometry.setAttribute(
        "position",
        new THREE.BufferAttribute(part.positions, 3),
      );
      geometry.setAttribute(
        "normal",
        new THREE.BufferAttribute(part.normals, 3),
      );
      if (part.indices)
        geometry.setIndex(new THREE.BufferAttribute(part.indices, 1));
    }
    const color = part.color ?? 0x91a0ae;
    let material = this.materials.get(color);
    if (!material) {
      material = new THREE.MeshStandardMaterial({
        color,
        side: THREE.DoubleSide,
      });
      this.materials.set(color, material);
    }
    const mesh = new THREE.Mesh(geometry, material);
    mesh.matrix.fromArray(part.matrix);
    mesh.matrixAutoUpdate = false;
    mesh.userData = { sourceId: part.sourceId, address: part.address };
    this.meshes.push(mesh);
    this.group.add(mesh);
  }

  get templateCount() {
    return this.geometries.size;
  }

  select(mesh?: DevMesh) {
    if (this.selected?.mesh === mesh) return;
    if (this.selected) this.selected.mesh.material = this.selected.original;
    this.selected = undefined;
    if (mesh) {
      this.highlight ??= new THREE.MeshStandardMaterial({
        emissive: 0xb36603,
        side: THREE.DoubleSide,
      });
      this.highlight.color.copy(mesh.material.color);
      this.selected = { mesh, original: mesh.material };
      mesh.material = this.highlight;
    }
  }

  dispose() {
    this.select();
    this.group.clear();
    this.meshes.length = 0;
    for (const geometry of this.geometries.values()) geometry.dispose();
    for (const material of this.materials.values()) material.dispose();
    this.highlight?.dispose();
    this.highlight = undefined;
    this.geometries.clear();
    this.materials.clear();
  }
}

export async function openDevAsset(
  bytes: ArrayBuffer,
  name: string,
  camera: THREE.Camera,
  signal: AbortSignal,
): Promise<ProbeAsset> {
  const data = await loadDevProbe(bytes, name, signal);
  const display = new DevMeshes();
  function dispose() {
    display.dispose();
    data.dispose();
  }
  try {
    if (signal.aborted) throw new DOMException("已取消 DEV 探针", "AbortError");
    for (const part of data.parts) display.add(part);
    const bounds = new THREE.Box3().setFromObject(display.group);
    return {
      object: display.group,
      bounds,
      dispose,
      summary: {
        engine: "SDK DEV",
        parts: display.meshes.length,
        templates: display.templateCount,
        rootCbm: data.rootCbm,
        counts: data.counts,
        sourceSha256: data.sourceSha256,
        diagnostics: data.diagnostics,
      },
      async pick(canvas, x, y) {
        const rect = canvas.getBoundingClientRect();
        const ray = new THREE.Raycaster();
        ray.setFromCamera(
          new THREE.Vector2(
            ((x - rect.left) * 2) / rect.width - 1,
            1 - ((y - rect.top) * 2) / rect.height,
          ),
          camera,
        );
        const hit = ray.intersectObjects<DevMesh>(display.meshes, false)[0];
        display.select(hit?.object);
        return hit
          ? {
              sourceId: hit.object.userData.sourceId,
              address: hit.object.userData.address,
              face: hit.faceIndex,
            }
          : null;
      },
    };
  } catch (e) {
    dispose();
    throw e;
  }
}

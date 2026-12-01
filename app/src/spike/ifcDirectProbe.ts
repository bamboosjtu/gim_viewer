import {
  Box3,
  BufferAttribute,
  BufferGeometry,
  Color,
  DoubleSide,
  Group,
  InterleavedBuffer,
  InterleavedBufferAttribute,
  Mesh,
  MeshStandardMaterial,
  Raycaster,
  Vector2,
} from "three";
import directWorker from "./ifcDirectWorker.ts?worker&url";
import type { ProbePart } from "./ifcDirectWorker";
import type { IfcProbeCamera } from "./ifcProbe";
import { runIfcWorker } from "../projects/viewer/ifcWorkerPort";

/** Measures one product, independently of Fragments conversion and tiling. */
export async function loadIfcDirectProbe(
  bytes: ArrayBuffer,
  sourceId: string,
  camera: IfcProbeCamera,
  signal: AbortSignal,
) {
  const { expressId, parts } = await runIfcWorker<{
    expressId: number;
    parts: ProbePart[];
  }>(directWorker, bytes, signal);
  if (signal.aborted)
    throw new DOMException("IFC load cancelled", "AbortError");
  const object = new Group();
  const resources: (BufferGeometry | MeshStandardMaterial)[] = [];
  let disposed = false;
  const dispose = async () => {
    if (disposed) return;
    disposed = true;
    signal.removeEventListener("abort", dispose);
    object.removeFromParent();
    object.clear();
    for (const resource of resources.splice(0)) resource.dispose();
  };
  try {
    for (const part of parts) {
      const geometry = new BufferGeometry();
      resources.push(geometry);
      const interleaved = new InterleavedBuffer(part.vertices, 6);
      geometry.setAttribute(
        "position",
        new InterleavedBufferAttribute(interleaved, 3, 0),
      );
      geometry.setAttribute(
        "normal",
        new InterleavedBufferAttribute(interleaved, 3, 3),
      );
      geometry.setIndex(new BufferAttribute(part.indices, 1));
      const material = new MeshStandardMaterial({
        color: new Color(...part.color),
        side: DoubleSide,
      });
      resources.push(material);
      const mesh = new Mesh(geometry, material);
      mesh.matrixAutoUpdate = false;
      mesh.matrix.fromArray(part.matrix);
      object.add(mesh);
    }
    object.updateMatrixWorld(true);
    const bounds = new Box3().setFromObject(object);
    signal.addEventListener("abort", dispose, { once: true });
    return {
      object,
      bounds,
      fragmentBytes: 0,
      expressId,
      dispose,
      async update() {
        object.updateMatrixWorld(true);
      },
      async pick(canvas: HTMLCanvasElement, clientX: number, clientY: number) {
        if (disposed) return null;
        const rect = canvas.getBoundingClientRect();
        const ndc = new Vector2(
          (2 * (clientX - rect.left)) / rect.width - 1,
          1 - (2 * (clientY - rect.top)) / rect.height,
        );
        const ray = new Raycaster();
        ray.setFromCamera(ndc, camera);
        return ray.intersectObjects(object.children, false).length
          ? { sourceId, expressId }
          : null;
      },
    };
  } catch (error) {
    await dispose();
    throw error;
  }
}

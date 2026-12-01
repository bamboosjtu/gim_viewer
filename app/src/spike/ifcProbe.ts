import { FragmentsModels } from "@thatopen/fragments";
import fragmentWorker from "@thatopen/fragments/worker?worker&url";
import { convertIfcSource } from "../projects/viewer/ifcWorkerPort";
import {
  Vector2,
  type OrthographicCamera,
  type PerspectiveCamera,
} from "three";

export type IfcProbeCamera = PerspectiveCamera | OrthographicCamera;

/** Takes ownership of the IFC bytes. The caller owns the returned scene lease. */
export async function loadIfcProbe(
  bytes: ArrayBuffer,
  sourceId: string,
  camera: IfcProbeCamera,
  signal: AbortSignal,
) {
  const converted = await convertIfcSource(bytes, signal);
  if (signal.aborted)
    throw new DOMException("IFC load cancelled", "AbortError");
  // Fragments 3.4.6 requires a pool cap of at least two. This is its tiling
  // worker limit; the single source conversion worker has already terminated.
  const manager = new FragmentsModels(fragmentWorker, {
    maxWorkers: 2,
    classicWorker: true,
  });
  const fragmentBytes = converted.byteLength;
  let disposal: Promise<void> | undefined;
  let loading = true;
  const dispose = () => {
    signal.removeEventListener("abort", cancel);
    return (disposal ??= manager.dispose());
  };
  const cancel = () => {
    if (loading) manager.abort(sourceId);
    else void dispose().catch(() => {});
  };
  signal.addEventListener("abort", cancel, { once: true });
  try {
    const model = await manager.load(converted, { modelId: sourceId, camera });
    loading = false;
    if (signal.aborted)
      throw new DOMException("IFC load cancelled", "AbortError");
    const bounds = model.box.clone();
    if (bounds.isEmpty()) throw new Error("IFC source has no drawable bounds");
    return {
      object: model.object,
      bounds,
      fragmentBytes,
      dispose,
      update: () => manager.update(true),
      async pick(canvas: HTMLCanvasElement, clientX: number, clientY: number) {
        if (signal.aborted || disposal) return null;
        const hit = await model.raycast({
          dom: canvas,
          camera,
          mouse: new Vector2(clientX, clientY),
        });
        if (
          !hit ||
          !(await model.getVisible([hit.localId]))[0] ||
          signal.aborted ||
          disposal
        )
          return null;
        // IfcImporter uses the source mesh expressID as its local ID.
        return { sourceId, expressId: hit.localId };
      },
    };
  } catch (error) {
    await dispose();
    throw error;
  }
}

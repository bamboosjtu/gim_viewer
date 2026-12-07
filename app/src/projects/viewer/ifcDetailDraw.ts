import * as THREE from "three";
import { compileIfcObject, type MeshData } from "@gim/gim-sdk/geometry";
import type { IfcDetailReply } from "./ifcDetailProtocol";
import { canInstance, DevDrawGroup } from "./devDrawGroups";
import type { DevCluster } from "./devBatch";

/** The shared geometry core returns neutral millimetres. Use the same source-to-viewer
 * anchor, axis conversion and unit scale as desktop object refinement. */
export function drawIfcDetails(
  result: IfcDetailReply,
  path: string,
  modelId: string,
  sha: string,
  lod: 1 | 2,
  anchor: THREE.Matrix4,
  textureSize: number,
) {
  const meshes = new Map<string, MeshData>(),
    buckets = new Map<string, DevCluster>(),
    ids = new Set<number>();
  for (const item of result.objects) {
    const input = item.parts.map((part) => ({
      ...part,
      ...result.meshes.get(part.geometryId)!,
    }));
    const batch = compileIfcObject(
      {
        sourceVersion: sha,
        sourcePath: path,
        modelId,
        expressId: item.expressId,
        globalId: item.globalId,
        frame: { kind: "source" },
        parts: input,
      },
      lod,
    );
    for (const object of batch.objects)
      for (const [index, part] of object.parts.entries()) {
        const geometry = batch.templates.get(part.templateKey);
        if (geometry?.kind !== "mesh") continue;
        const matrix = new THREE.Matrix4().fromArray(part.localToParent);
        const [r, g, b, opacity] = part.rgba ?? [1, 1, 1, 1],
          color = new THREE.Color(r, g, b).getHex();
        const instance = canInstance(matrix),
          key = JSON.stringify([
            part.templateKey,
            color,
            opacity,
            instance ? null : [item.expressId, index],
          ]);
        const bucket = buckets.get(key) ?? {
          meshKey: part.templateKey,
          color,
          opacity,
          instance,
          placements: [],
        };
        bucket.placements.push({
          identity: {
            root: String(item.expressId),
            assembly: String(index),
            modelId,
            expressId: item.expressId,
          },
          matrix,
        });
        buckets.set(key, bucket);
        meshes.set(part.templateKey, geometry.mesh);
        ids.add(item.expressId);
      }
  }
  const draw = new DevDrawGroup(
    { clusters: [...buckets.values()], meshes },
    [],
    textureSize,
  );
  draw.object.matrixAutoUpdate = false;
  if (import.meta.env.VITE_GIM_GPU_DIAGNOSTICS === "1")
    draw.object.userData.gpuSource = "ifc-l" + lod;
  draw.object.matrix
    .copy(anchor)
    .multiply(new THREE.Matrix4().makeRotationX(-Math.PI / 2))
    .scale(new THREE.Vector3(0.001, 0.001, 0.001));
  draw.object.matrixWorldNeedsUpdate = true;
  draw.freezePlacement();
  return { draw, ids, lod };
}

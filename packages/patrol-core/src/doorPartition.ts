import type { PatrolMeshPart } from "./doorMesh.js";

// Partition only an explicitly classified composite host whose original IFC parts could
// not be articulated. Shared physical edges connect triangles across duplicated normals.
export function partitionDoorParts(
  parts: readonly PatrolMeshPart[],
): PatrolMeshPart[] {
  return parts.flatMap((part, sourcePartIndex) => {
    const count = part.indices.length / 3;
    if (!count || count > 150000) return [{ ...part, sourcePartIndex }];
    const parents = Uint32Array.from({ length: count }, (_, i) => i);
    const root = (i: number) => {
      while (parents[i] !== i) {
        parents[i] = parents[parents[i]];
        i = parents[i];
      }
      return i;
    };
    const edges = new Map<string, number>(),
      vertices = new Map<string, number>();
    const ids = new Uint32Array(part.vertices.length / 6);
    for (let i = 0; i < ids.length; i++) {
      const at = i * 6,
        key =
          part.vertices[at] +
          "," +
          part.vertices[at + 1] +
          "," +
          part.vertices[at + 2];
      const id = vertices.get(key) ?? vertices.size;
      vertices.set(key, id);
      ids[i] = id;
    }
    for (let t = 0; t < count; t++)
      for (let k = 0; k < 3; k++) {
        const a = ids[part.indices[t * 3 + k]],
          b = ids[part.indices[t * 3 + ((k + 1) % 3)]];
        if (a === b) continue;
        const key = a < b ? a + "/" + b : b + "/" + a,
          other = edges.get(key);
        if (other === undefined) edges.set(key, t);
        else parents[root(t)] = root(other);
      }
    const groups = new Map<number, number[]>();
    for (let i = 0; i < count; i++) {
      const key = root(i),
        list = groups.get(key) ?? [];
      list.push(i);
      groups.set(key, list);
    }
    if (groups.size === 1 || groups.size > 256)
      return [{ ...part, sourcePartIndex }];
    return [...groups.values()].map((sourceTriangles) => {
      const remap = new Map<number, number>(),
        vertices: number[] = [],
        indices: number[] = [];
      for (const t of sourceTriangles)
        for (let j = 0; j < 3; j++) {
          const old = part.indices[t * 3 + j];
          let idx = remap.get(old);
          if (idx === undefined) {
            idx = remap.size;
            remap.set(old, idx);
            vertices.push(...part.vertices.subarray(old * 6, old * 6 + 6));
          }
          indices.push(idx);
        }
      return {
        ...part,
        vertices: Float32Array.from(vertices),
        indices: Uint32Array.from(indices),
        sourcePartIndex,
        sourceTriangles,
      };
    });
  });
}

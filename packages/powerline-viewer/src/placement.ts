import type { CompiledGeometrySource } from "@gim/gim-sdk/geometry";

/** Compare the explicitly bound tower port with its string origin. Never use a nearest-point search. */
export function portScale(
  source: CompiledGeometrySource,
  name: string,
  matrix: readonly number[],
) {
  if (!name || name.includes("/")) return;
  const hits = source.objects.flatMap((o) =>
    o.ports
      .filter((p) => p.name === name)
      .map((p) => ({ ...p, shift: o.localToSource[14] })),
  );
  if (hits.length !== 1) return;
  const [x, y, z] = hits[0].position;
  const scales = [1, 1000].filter(
    (k) =>
      Math.hypot(
        matrix[12] * k - x,
        matrix[13] * k - y,
        matrix[14] * k - z - hits[0].shift,
      ) <= 1,
  );
  return scales.length === 1 ? scales[0] : undefined;
}
export function translationUnits(m: readonly number[], scale: number) {
  if (scale === 1) return m;
  const copy = [...m];
  for (const i of [12, 13, 14]) copy[i] *= scale;
  return copy;
}
export function lowerTemplate(
  source: CompiledGeometrySource,
  shift: number,
): CompiledGeometrySource {
  if (!shift) return source;
  return {
    ...source,
    objects: source.objects.map((o) => {
      const localToSource = [...o.localToSource];
      localToSource[14] += shift;
      return { ...o, localToSource };
    }),
  };
}

/** Display fallback when no unique G point agrees with the string origin.
 * Compare only lengths from this assembly. Never snap a string to a port. */
export function stringPlacementScale(
  heightMetres: number | undefined,
  z: number,
) {
  if (!heightMetres || !(heightMetres > 0) || !(z > 0)) return;
  const ratio = z / heightMetres;
  if (ratio >= 1 / 3 && ratio <= 3) return 1000;
  if (ratio >= 1000 / 3 && ratio <= 3000) return 1;
}

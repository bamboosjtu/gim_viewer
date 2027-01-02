type Geo = [number, number, number?];
export type GroundPoint = { x: number; y: number; z: number; radius: number };
/** CGCS2000 local horizontal approximation. Normal heights are differences, never ellipsoidal inputs. */
export function localFrame(origin: Geo) {
  const radians = Math.PI / 180,
    phi = origin[1] * radians,
    f = 1 / 298.257222101,
    e = f * (2 - f),
    d = 1 - e * Math.sin(phi) ** 2;
  const east = (radians * 6378137 * Math.cos(phi)) / Math.sqrt(d),
    north = (radians * 6378137 * (1 - e)) / Math.pow(d, 1.5);
  return (p: Geo): [number, number, number] => [
    (p[0] - origin[0]) * east,
    (p[1] - origin[1]) * north,
    (p[2] ?? origin[2] ?? 0) - (origin[2] ?? 0),
  ];
}
export function fitGround(x: number, y: number, points: GroundPoint[]) {
  let w = 0,
    z = 0;
  for (const p of points) {
    const distance = Math.hypot(x - p.x, y - p.y) - p.radius;
    if (distance <= 1e-7) return p.z;
    const weight = 1 / (distance * distance);
    w += weight;
    z += p.z * weight;
  }
  return w ? z / w : undefined;
}
export function validLocation(p: Geo) {
  return (
    Number.isFinite(p[0]) &&
    Number.isFinite(p[1]) &&
    Math.abs(p[0]) <= 180 &&
    Math.abs(p[1]) <= 90 &&
    (p[2] == null || Number.isFinite(p[2]))
  );
}
/** Explicit FAM spacing disambiguates the translation units. */
export function bundleScale(
  points: number[][],
  spacing?: number,
  mode: "strict" | "preview" = "strict",
) {
  if (!spacing || spacing <= 0 || points.length < 2 || points.length > 32)
    return;
  let gap = Infinity;
  for (let i = 1; i < points.length; i++)
    for (let j = 0; j < i; j++) {
      const a = points[i],
        b = points[j];
      gap = Math.min(gap, Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]));
    }
  const matches = [1, 0.001].filter((scale) => {
    const actual = gap * scale * 1000;
    // A clamp can differ from nominal FAM spacing. For display only, a factor
    // of two still distinguishes metres from millimetres without snapping it.
    return mode === "preview"
      ? actual > 0 && actual >= spacing / 2 && actual <= spacing * 2
      : Math.abs(actual - spacing) <= 10;
  });
  return matches.length === 1 ? matches[0] : undefined;
}

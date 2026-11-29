import type { Coordinate } from "./domain.js";
export function coordinateFromBlha(value?: string): Coordinate | undefined {
  if (!value) return;
  const tokens = value.split(",");
  if (tokens.length < 2 || !tokens[0].trim() || !tokens[1].trim()) return;
  const [lat, lon] = tokens.map(Number),
    elev = tokens[2]?.trim() ? Number(tokens[2]) : undefined;
  if (
    !Number.isFinite(lat) ||
    !Number.isFinite(lon) ||
    Math.abs(lat) > 90 ||
    Math.abs(lon) > 180
  )
    return;
  return Number.isFinite(elev) ? [lon, lat, elev] : [lon, lat];
}
export function horizontalDistance(a: Coordinate, b: Coordinate): number {
  const rad = Math.PI / 180;
  const v =
    Math.sin(((b[1] - a[1]) * rad) / 2) ** 2 +
    Math.cos(a[1] * rad) *
      Math.cos(b[1] * rad) *
      Math.sin(((b[0] - a[0]) * rad) / 2) ** 2;
  return 12742000 * Math.asin(Math.sqrt(Math.min(1, v)));
}

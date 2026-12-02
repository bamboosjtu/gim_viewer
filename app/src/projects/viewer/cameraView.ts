export interface CameraView {
  position: number[];
  target: number[];
  near: number;
  far: number;
}
const prefix = "gim-mobile-camera:";
const vector = (value: unknown): value is number[] =>
  Array.isArray(value) && value.length === 3 && value.every(Number.isFinite);

export function readCameraView(
  sha: string,
  frame: string,
): CameraView | undefined {
  try {
    const data = JSON.parse(localStorage.getItem(prefix + sha) ?? "null");
    if (data?.frame !== frame) return;
    const position: unknown = data.position,
      target: unknown = data.target;
    if (!vector(position) || !vector(target)) return;
    const { near, far } = data;
    if (
      !Number.isFinite(near) ||
      !Number.isFinite(far) ||
      near <= 0 ||
      far <= near
    )
      return;
    if (position.every((value, index) => value === target[index])) return;
    return { near, far, position, target };
  } catch {
    return undefined;
  }
}
export function writeCameraView(sha: string, frame: string, view: CameraView) {
  try {
    localStorage.setItem(prefix + sha, JSON.stringify({ ...view, frame }));
  } catch {
    /* Preferences may be unavailable during shutdown. */
  }
}

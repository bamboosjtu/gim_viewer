import { Matrix4, Vector3 } from "three";

/** Read the actual, awaited Fragments axes. Entries are in viewer-axis metres. */
export function matrixFromIfcCoordinates(values: readonly number[]) {
  if (values.length !== 9 || !values.every(Number.isFinite))
    throw Error("IFC 坐标数据无效");
  const [x, y, z, xx, xy, xz, yx, yy, yz] = values;
  const depth = new Vector3(xx, xy, xz).cross(new Vector3(yx, yy, yz));
  const matrix = new Matrix4().set(
    xx,
    yx,
    depth.x,
    x,
    xy,
    yy,
    depth.y,
    y,
    xz,
    yz,
    depth.z,
    z,
    0,
    0,
    0,
    1,
  );
  if (Math.abs(matrix.determinant()) < 1e-12) throw Error("IFC 坐标基准退化");
  return matrix;
}

export function alignIfcFrame(anchor: Matrix4, localFrame: Matrix4) {
  return anchor.clone().multiply(localFrame.clone().invert());
}

import { Matrix4, Vector3 } from "three";
type Vec3 = [number, number, number];

export interface DoorMotionDescriptor {
  kind?: "swing" | "rollup";
  travel?: number;
  assembly?: string;
  sourceId: string;
  leafRepresentationId: string;
  hingePosition: Vec3;
  hingeAxis: Vec3;
  openAngle: number;
  closedAngle: number;
  radius: number;
  closedTip: Vec3;
  openingCenter?: Vec3;
  evidence: string[];
}
export function doorTransform(d: DoorMotionDescriptor, angle: number) {
  if (d.kind === "rollup")
    return new Matrix4().makeTranslation(
      0,
      0,
      (d.travel ?? 0) * (angle / d.openAngle),
    );
  const [x, y, z] = d.hingePosition;
  return new Matrix4()
    .makeTranslation(x, y, z)
    .multiply(
      new Matrix4().makeRotationAxis(new Vector3(...d.hingeAxis), angle),
    )
    .multiply(new Matrix4().makeTranslation(-x, -y, -z));
}

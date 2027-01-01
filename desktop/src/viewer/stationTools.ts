import * as T from 'three';
import type { StationMode, StationTool } from '../shared/stationScene.js';
import { StationDoor } from './stationDoor.js';
import { StationPatrol } from './stationPatrol.js';
import { patrolProfile } from '@gim/patrol-core/navigation';
import type { DrawBlock } from './stationPick.js';
import type { StationPick } from './stationPick.js';

export function sectionPlane(box: T.Box3, axis: 0 | 1 | 2, ratio: number, reverse: boolean) {
  const position = T.MathUtils.lerp(
    box.min.getComponent(axis),
    box.max.getComponent(axis),
    T.MathUtils.clamp(ratio, 0, 1),
  );
  const sign = reverse ? 1 : -1;
  return new T.Plane(new T.Vector3().setComponent(axis, sign), -sign * position);
}
export function measureSpan(a: T.Vector3, b: T.Vector3) {
  return {
    distance: a.distanceTo(b),
    horizontal: Math.hypot(b.x - a.x, b.z - a.z),
    height: b.y - a.y,
  };
}
export class StationTools {
  private mode: StationMode = 'orbit';
  private travel?: T.Vector3;
  private yaw = 0;
  private pitch = 0;
  private points: T.Vector3[] = [];
  private segment = new T.Line(
    new T.BufferGeometry(),
    new T.LineBasicMaterial({ color: 0xf15a22, depthTest: false, depthWrite: false }),
  );
  private dots = new T.Points(
    this.segment.geometry,
    new T.PointsMaterial({
      size: 11,
      sizeAttenuation: false,
      color: 0x006dd1,
      depthTest: false,
      depthWrite: false,
    }),
  );
  private message = '';
  private door: StationDoor;
  private patrol: StationPatrol;
  invalidate() {
    this.door.reset();
    this.patrol.clear();
  }
  constructor(
    scene: T.Scene,
    private camera: T.PerspectiveCamera,
    private picker: StationPick,
    private renderer: T.WebGLRenderer,
    private box: T.Box3,
    draws: DrawBlock[] = [],
    mask: (d: DrawBlock, i: number, undo: (() => void)[]) => void = () => {},
  ) {
    this.door = new StationDoor(scene, picker, mask);
    this.patrol = new StationPatrol(draws, picker, this.door);
    this.segment.renderOrder = 9998;
    this.dots.renderOrder = 9999;
    this.segment.visible = this.dots.visible = false;
    this.segment.geometry.setAttribute('position', new T.BufferAttribute(new Float32Array(6), 3));
    this.segment.frustumCulled = this.dots.frustumCulled = false;
    scene.add(this.segment, this.dots);
  }
  get walking() {
    return !!this.travel;
  }
  private reset(mode: StationMode) {
    this.invalidate();
    this.mode = mode;
    this.travel = undefined;
    this.points = [];
    this.segment.visible = this.dots.visible = false;
    this.picker.plane = undefined;
    this.renderer.clippingPlanes = [];
    this.message = '';
  }
  handle(m: StationTool) {
    if (m.action === 'roles') this.patrol.roles = m.rows;
    if (m.action === 'door' && this.mode === 'patrol' && this.travel) {
      this.message = this.door.toggle(this.camera, this.patrol.roles);
      this.patrol.clear();
    }
    if (m.action === 'mode') this.reset(m.mode);
    if (m.action === 'slice' && this.mode === 'section') {
      const plane = sectionPlane(this.box, m.axis, m.ratio, m.reverse);
      this.picker.plane = plane;
      this.renderer.clippingPlanes = [plane];
      this.message =
        '截面位置 ' + (-plane.constant / plane.normal.getComponent(m.axis)).toFixed(2) + ' m';
    }
    if (m.action === 'point') {
      const point = this.picker.cast(this.camera, m.x, m.y)?.point;
      if (!point) this.message = '未命中可见表面，请重新选点';
      else if (this.mode === 'distance') this.measure(point);
      else if (this.mode === 'walk' || this.mode === 'patrol') this.place(point);
    }
    if (m.action === 'step') this.step(m.forward, m.side, m.rise);
    return {
      message: this.message,
      points: this.points.map((p) => p.toArray()),
      walking: this.walking,
    };
  }
  private step(forward: number, side: number, rise: number) {
    if (!this.travel) return;
    const delta = this.forward()
      .multiplyScalar(forward)
      .addScaledVector(new T.Vector3(Math.cos(this.yaw), 0, Math.sin(this.yaw)), side);
    if (this.mode !== 'patrol') {
      this.travel.add(delta);
      this.travel.y += rise;
      return;
    }
    const feet = this.travel.clone();
    feet.y -= patrolProfile.eyeHeight;
    const hit = this.patrol.move(feet, delta.clampLength(0, 0.18));
    if (!hit.feet) {
      this.message = hit.reason ?? '无法通行';
      return;
    }
    this.travel = hit.feet;
    this.travel.y += patrolProfile.eyeHeight;
    this.message = '近似碰撞 · WASD 行走 · E 开关门';
  }
  private measure(point: T.Vector3) {
    if (this.points.length === 2) this.points = [];
    this.points.push(point.clone());
    const g = this.segment.geometry,
      attr = g.getAttribute('position');
    this.points.forEach((p, i) => attr.setXYZ(i, p.x, p.y, p.z));
    attr.needsUpdate = true;
    g.setDrawRange(0, this.points.length);
    this.dots.visible = true;
    this.segment.visible = this.points.length === 2;
    this.message = '已选起点，请单击终点';
    if (this.segment.visible) {
      const d = measureSpan(this.points[0], this.points[1]);
      this.message =
        '距离 ' +
        d.distance.toFixed(3) +
        ' m　水平 ' +
        d.horizontal.toFixed(3) +
        ' m　高差 ' +
        d.height.toFixed(3) +
        ' m';
    }
  }
  private place(p: T.Vector3) {
    const dir = this.camera.getWorldDirection(new T.Vector3());
    this.yaw = Math.atan2(dir.x, -dir.z);
    this.pitch = 0;
    if (this.mode === 'patrol') {
      this.invalidate();
      const hit = this.patrol.move(p, new T.Vector3());
      if (!hit.feet) {
        this.message = hit.reason ?? '请选择有支撑的地面';
        return;
      }
      this.travel = hit.feet;
      this.travel.y += patrolProfile.eyeHeight;
      this.message = '近似碰撞 · WASD 行走 · E 开关门';
      return;
    }
    this.travel = p.clone();
    this.travel.y += 1.65;
    this.message = 'WASD 移动 · Q/E 升降 · 拖动环视 · Shift 加速';
  }
  private forward() {
    return new T.Vector3(Math.sin(this.yaw), 0, -Math.cos(this.yaw));
  }
  look(x: number, y: number) {
    this.yaw -= x * 3;
    this.pitch = T.MathUtils.clamp(this.pitch + y * 3, -1.5, 1.5);
  }
  orient() {
    if (!this.travel) return;
    this.camera.position.copy(this.travel);
    const focus = this.forward().multiplyScalar(Math.cos(this.pitch));
    focus.y = Math.sin(this.pitch);
    focus.multiplyScalar(5).add(this.travel);
    this.camera.lookAt(focus);
    return focus;
  }
}

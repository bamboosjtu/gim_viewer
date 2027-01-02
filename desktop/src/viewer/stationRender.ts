import * as T from 'three';
import {
  sceneLayout,
  type StationScene,
  type SceneBlock,
  type StationRequest,
} from '../shared/stationScene.js';

import { sameSource, StationPick, stationFocus, type DrawBlock } from './stationPick.js';
import { StationResidency } from './stationResidency.js';
import { StationTools } from './stationTools.js';
export function blockGeometry(block: SceneBlock) {
  const { vertices, indices, scale, data, offset = 0 } = block;
  const { normal, color, index } = sceneLayout(vertices, indices, scale);
  const g = new T.BufferGeometry();
  const pos = scale
    ? new Uint16Array(data, offset, vertices * 3)
    : new Float32Array(data, offset, vertices * 3);
  g.setAttribute('position', new T.BufferAttribute(pos, 3, !!scale));
  if (block.kind !== 'line')
    g.setAttribute(
      'normal',
      new T.BufferAttribute(new Int8Array(data, offset + normal, vertices * 3), 3, true),
    );
  g.setAttribute(
    'color',
    new T.BufferAttribute(new Uint8Array(data, offset + color, vertices * 4), 4, true),
  );
  const ids =
    vertices > 65535
      ? new Uint32Array(data, offset + index, indices)
      : new Uint16Array(data, offset + index, indices);
  g.setIndex(new T.BufferAttribute(ids, 1));
  // Floating-point blocks contain very large parts or site surfaces. No second vertex scan.
  if (scale) g.boundingSphere = new T.Sphere(new T.Vector3(0.5, 0.5, 0.5), 0.867);
  return g;
}
export class StationRender {
  private readonly residency = new StationResidency();
  private readonly draws: DrawBlock[] = [];
  readonly picker = new StationPick(this.draws);
  private readonly solid = new T.MeshPhongMaterial({
    side: T.DoubleSide,
    vertexColors: true,
    shininess: 28,
    specular: 0x131617,
  });
  private readonly glass = this.solid.clone();
  private readonly instanced = this.solid.clone();
  private readonly line = new T.LineBasicMaterial({ vertexColors: true });
  private readonly restore: (() => void)[] = [];
  private readonly scene = new T.Scene();
  readonly tools: StationTools;
  readonly camera = new T.PerspectiveCamera(60, 1, 0.05, 30000);
  private readonly renderer: T.WebGLRenderer;
  private readonly target = new T.Vector3();
  private readonly orbit = new T.Spherical();
  private readonly box: T.Box3;
  constructor(canvas: OffscreenCanvas, model: StationScene, width: number, height: number) {
    this.renderer = new T.WebGLRenderer({ canvas, antialias: true, logarithmicDepthBuffer: true });
    this.scene.background = new T.Color(0xe9eef3);
    const key = new T.DirectionalLight(0xfff9ef, 1.38);
    key.position.set(5, 9, 4);
    const edge = new T.DirectionalLight(0xd6e5ff, 0.35);
    edge.position.set(-6, 4, -5);
    this.scene.add(key, edge, new T.HemisphereLight(0xffffff, 0xa3abb3, 0.91));
    this.glass.transparent = true;
    this.glass.depthWrite = false;
    this.instanced.vertexColors = false;
    for (const b of model.blocks) this.addBlock(b, false);
    this.box = stationFocus(model);
    this.tools = new StationTools(
      this.scene,
      this.camera,
      this.picker,
      this.renderer,
      this.box,
      this.draws,
      (d, i, undo) => this.mask(d, i, undo),
    );
    this.resize(width, height);
    this.home();
  }
  stage(blocks: SceneBlock[]) {
    for (const b of blocks) this.addBlock(b, false);
  }
  finish(model: StationScene) {
    this.box.copy(stationFocus(model));
    this.home();
  }
  viewPriority() {
    this.camera.position.setFromSpherical(this.orbit).add(this.target);
    this.camera.lookAt(this.target);
    this.camera.updateMatrixWorld();
    const frustum = new T.Frustum().setFromProjectionMatrix(
      new T.Matrix4().multiplyMatrices(
        this.camera.projectionMatrix,
        this.camera.matrixWorldInverse,
      ),
    );
    const box = new T.Box3();
    return ({ extent }: { extent: readonly number[] }) => {
      box.min.fromArray(extent);
      box.max.fromArray(extent, 3);
      return { visible: frustum.intersectsBox(box), distance: box.distanceToPoint(this.target) };
    };
  }
  private addBlock(b: SceneBlock, detail: boolean) {
    const g = blockGeometry(b);
    let object: T.Mesh | T.LineSegments;
    if (b.matrices) {
      const inst = new T.InstancedMesh(g, this.instanced, b.sources.length);
      inst.instanceMatrix.array.set(b.matrices);
      const color = new T.Color().fromBufferAttribute(g.getAttribute('color'), 0);
      for (let i = 0; i < inst.count; i++) inst.setColorAt(i, color);
      // This shader reads the per-instance attribute. Do not allocate an unused vertex VBO.
      g.deleteAttribute('color');
      inst.frustumCulled = false;
      object = inst;
    } else {
      object =
        b.kind === 'line'
          ? new T.LineSegments(g, this.line)
          : new T.Mesh(g, b.kind === 'glass' ? this.glass : this.solid);
      object.position.fromArray(b.origin);
      object.scale.setScalar(b.scale || 1);
      object.frustumCulled = !!b.scale;
    }
    if (b.extent && (!b.scale || b.matrices)) {
      const sphere = new T.Box3(
        new T.Vector3().fromArray(b.extent),
        new T.Vector3().fromArray(b.extent, 3),
      ).getBoundingSphere(new T.Sphere());
      sphere.radius += 0.003;
      if (object instanceof T.InstancedMesh) object.boundingSphere = sphere;
      else g.boundingSphere = sphere;
      object.frustumCulled = true;
    }
    object.userData.detail = detail;
    object.matrixAutoUpdate = false;
    object.updateMatrix();
    this.residency.track(object);
    this.draws.push({ object, block: b });
    this.scene.add(object);
  }
  private mask(draw: DrawBlock, i: number, undo = this.restore) {
    const { object, block } = draw;
    if (object instanceof T.InstancedMesh) {
      const m = new T.Matrix4();
      object.getMatrixAt(i, m);
      const set = (v: T.Matrix4) => {
        object.setMatrixAt(i, v);
        object.instanceMatrix.needsUpdate = true;
      };
      undo.push(() => set(m));
      set(new T.Matrix4().makeScale(0, 0, 0));
      return;
    }
    const idx = object.geometry.index!,
      start = block.ranges[i * 10 + 6],
      count = block.ranges[i * 10 + 7];
    const old = idx.array.slice(start, start + count);
    const update = () => {
      idx.addUpdateRange(start, count);
      idx.needsUpdate = true;
    };
    undo.push(() => {
      idx.array.set(old, start);
      update();
    });
    idx.array.fill(old[0], start, start + count);
    update();
  }
  detail(root: string, model?: StationScene) {
    this.tools.invalidate();
    this.picker.clear();
    this.picker.changed();
    for (const undo of this.restore) undo();
    this.restore.length = 0;
    while (this.draws[this.draws.length - 1]?.object.userData.detail) {
      const { object } = this.draws.pop()!;
      this.scene.remove(object);
      this.residency.release(object);
    }
    this.picker.hidden = model ? root : undefined;
    if (model) {
      for (const d of this.draws)
        for (const [i, s] of d.block.sources.entries())
          if (s.kind === 'dev' && s.placement.root === root) this.mask(d, i);
      for (const b of model.blocks) this.addBlock(b, true);
    }
    if (root)
      this.picker.highlightSources(
        [{ kind: 'dev', placement: { root } }],
        (s) => s.kind === 'dev' && s.placement.root === root,
      );
  }
  pick(x: number, y: number, part: boolean) {
    const hit = this.picker.pick(this.camera, x, y, part);
    if (this.picker.hidden && (hit?.kind !== 'dev' || hit.placement.root !== this.picker.hidden)) {
      this.detail('');
      if (hit) this.picker.highlightSources([hit], (s) => sameSource(s, hit, part));
    }
    return hit;
  }
  select(targets: import('../shared/stationScene.js').SceneSource[], fit: boolean) {
    if (
      this.picker.hidden &&
      !targets.some((t) => t.kind === 'dev' && t.placement.root === this.picker.hidden)
    )
      this.detail('');
    const ids = new Set(targets.map(selectionKey));
    const b = this.picker.highlightSources(targets, (s) => ids.has(selectionKey(s)));
    if (fit && !b.isEmpty()) {
      b.getCenter(this.target);
      this.orbit.radius = Math.max(1, b.getSize(new T.Vector3()).length() * 1.25);
    }
  }
  private home() {
    this.box.getCenter(this.target);
    const aspect = this.camera.aspect;
    const dir = new T.Vector3(0.98, 0.82, 0.87).normalize();
    const right = new T.Vector3().crossVectors(this.camera.up, dir).normalize(),
      up = dir.clone().cross(right);
    const tan = Math.tan((this.camera.fov * Math.PI) / 360) * 1.06;
    let distance = 1;
    for (const x of [this.box.min.x, this.box.max.x])
      for (const y of [this.box.min.y, this.box.max.y])
        for (const z of [this.box.min.z, this.box.max.z]) {
          const off = new T.Vector3(x, y, z).sub(this.target);
          distance = Math.max(
            distance,
            off.dot(dir) + Math.max(Math.abs(off.dot(right)) / aspect, Math.abs(off.dot(up))) / tan,
          );
        }
    this.orbit.setFromVector3(dir.multiplyScalar(distance));
  }
  resize(w: number, h: number) {
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }
  move({ mode, x, y }: Extract<StationRequest, { type: 'move' }>) {
    if (this.tools.walking) {
      if (mode === 'zoom') this.tools.handle({ action: 'step', forward: -y * 4, side: 0, rise: 0 });
      else this.tools.look(x, y);
      return;
    }
    if (mode === 'home') this.home();
    if (mode === 'rotate') {
      this.orbit.theta -= x * 4;
      this.orbit.phi = T.MathUtils.clamp(this.orbit.phi - y * 4, 0.02, Math.PI - 0.02);
    }
    if (mode === 'pan') {
      const matrix = this.camera.matrixWorld,
        s = this.orbit.radius * 2 * Math.tan((this.camera.fov * Math.PI) / 360);
      this.target.addScaledVector(new T.Vector3().setFromMatrixColumn(matrix, 0), -x * s);
      this.target.addScaledVector(new T.Vector3().setFromMatrixColumn(matrix, 1), y * s);
    }
    if (mode === 'zoom')
      this.orbit.radius = T.MathUtils.clamp(this.orbit.radius * Math.exp(y), 0.15, 10000);
  }
  render(preview = false) {
    this.camera.position.setFromSpherical(this.orbit).add(this.target);
    this.camera.lookAt(this.target);
    const target = this.tools.orient() ?? this.target;
    this.residency.begin();
    this.renderer.render(this.scene, this.camera);
    this.residency.end();
    const { calls, frame } = this.renderer.info.render;
    if ((!calls && !preview && frame === 1) || this.renderer.getContext().isContextLost())
      throw Error('缓存场景无法绘制');
    return {
      pose: { eye: this.camera.position.toArray(), target: target.toArray() },
      draws: calls,
      frame,
    };
  }
}

function selectionKey(s: import('../shared/stationScene.js').SceneSource) {
  return s.kind === 'dev'
    ? JSON.stringify([s.placement.root, s.assemblyPath, s.devPath?.toLowerCase()])
    : JSON.stringify([s.modelId, s.expressId]);
}

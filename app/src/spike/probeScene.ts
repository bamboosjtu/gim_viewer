import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";

export interface ProbeAsset {
  object: THREE.Object3D;
  bounds: THREE.Box3;
  update?(): Promise<void>;
  pick(canvas: HTMLCanvasElement, x: number, y: number): Promise<unknown>;
  dispose(): void | Promise<void>;
  summary: Record<string, unknown>;
}

export class ProbeScene {
  readonly camera = new THREE.PerspectiveCamera(40, 1, 0.01, 10000);
  readonly renderer: THREE.WebGLRenderer;
  private readonly scene = new THREE.Scene();
  private readonly controls: OrbitControls;
  private frame = 0;
  private updating = false;
  private active?: ProbeAsset;

  constructor(private readonly canvas: HTMLCanvasElement) {
    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      powerPreference: "low-power",
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.scene.background = new THREE.Color(0xe8eff4);
    const light = new THREE.DirectionalLight(0xffffff, 2);
    light.position.set(3, 7, 4);
    this.scene.add(new THREE.HemisphereLight(0xffffff, 0x939eab, 1.8), light);
    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.enableDamping = false;
  }

  display(asset: ProbeAsset, drawn: () => void, error: (e: unknown) => void) {
    this.active = asset;
    this.scene.add(asset.object);
    const center = asset.bounds.getCenter(new THREE.Vector3());
    const radius = asset.bounds.getSize(new THREE.Vector3()).length() / 2;
    if (!Number.isFinite(radius) || radius <= 0)
      throw Error("模型无可用空间范围");
    const aspect =
      this.canvas.clientWidth / Math.max(1, this.canvas.clientHeight);
    const distance =
      (radius * 1.12) /
      Math.sin(Math.atan(Math.tan(Math.PI / 9) * Math.min(1, aspect)));
    this.camera.position
      .copy(center)
      .addScaledVector(new THREE.Vector3(1, 0.72, 1).normalize(), distance);
    this.camera.near = Math.max(0.001, distance / 10000);
    this.camera.far = (distance + radius) * 10;
    this.controls.target.copy(center);
    this.controls.update();
    let visible = false;
    const render = () => {
      if (this.active !== asset) return;
      try {
        this.resize();
        if (asset.update && !this.updating) {
          this.updating = true;
          void asset
            .update()
            .catch((e) => {
              if (this.active === asset) error(e);
            })
            .finally(() => {
              this.updating = false;
            });
        }
        this.renderer.render(this.scene, this.camera);
        if (!visible && this.renderer.info.render.triangles > 0) {
          visible = true;
          drawn();
        }
        this.frame = requestAnimationFrame(render);
      } catch (e) {
        error(e);
      }
    };
    render();
  }

  private resize() {
    const w = Math.max(1, this.canvas.clientWidth);
    const h = Math.max(1, this.canvas.clientHeight);
    const size = this.renderer.getSize(new THREE.Vector2());
    if (size.x !== w || size.y !== h || this.camera.aspect !== w / h) {
      this.renderer.setSize(w, h, false);
      this.camera.aspect = w / h;
      this.camera.updateProjectionMatrix();
    }
  }

  async dispose() {
    cancelAnimationFrame(this.frame);
    this.controls.dispose();
    const asset = this.active;
    this.active = undefined;
    const before = { ...this.renderer.info.memory };
    try {
      if (asset) {
        this.scene.remove(asset.object);
        await asset.dispose();
      }
    } finally {
      this.scene.clear();
      this.renderer.dispose();
      this.renderer.forceContextLoss();
    }
    return {
      before,
      after: { ...this.renderer.info.memory },
      contextLost: this.renderer.getContext().isContextLost(),
    };
  }
}

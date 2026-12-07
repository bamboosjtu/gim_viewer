import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import {
  RenderDemand,
  freezeContainerLocalMatrix,
} from "@gim/gim-primitives/geometry/renderDemand.js";
import type { CameraView } from "./cameraView";

const overviewDirection = new THREE.Vector3(3, 2.4, 3).normalize();

export class ViewerHost {
  readonly scene = new THREE.Scene();
  readonly camera = new THREE.PerspectiveCamera(42, 1, 0.01, 10000);
  readonly renderer: THREE.WebGLRenderer;
  readonly controls: OrbitControls;
  private frame = 0;
  private wake?: ReturnType<typeof setTimeout>;
  private readonly renderFlag = { needsUpdate: false };
  private readonly demand = new RenderDemand(this.renderFlag, undefined, 140);
  private ended = false;
  private paused = false;
  private frameCount = 0;
  private observer: ResizeObserver;
  private first = false;
  private resources = 0;

  constructor(
    readonly canvas: HTMLCanvasElement,
    private drawn: (geometry: { calls: number; triangles: number }) => void,
    private rendered?: (frame: number) => void,
    private graphicsUnavailable?: () => void,
  ) {
    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      powerPreference: "low-power",
    });
    this.renderer.setPixelRatio(Math.min(devicePixelRatio || 1, 1.75));
    freezeContainerLocalMatrix(this.scene);
    this.scene.background = new THREE.Color(0xebf1f6);
    const main = new THREE.DirectionalLight(0xffffff, 2.4);
    main.position.set(3, 6, 5);
    this.scene.add(new THREE.HemisphereLight(0xffffff, 0x889bab, 1.8), main);
    this.camera.position.set(3, 2.4, 3);
    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.addEventListener("change", this.invalidate);
    this.observer = new ResizeObserver(this.invalidate);
    this.observer.observe(canvas);
  }
  invalidate = () => this.requestRender(true);
  invalidateScene = () => this.requestRender(!this.first);
  private requestRender(urgent: boolean) {
    if (this.ended || this.paused) return;
    this.demand.request(urgent);
    this.scheduleFrame();
  }
  private scheduleFrame() {
    if (this.ended || this.paused || this.frame) return;
    this.demand.tick();
    if (this.renderFlag.needsUpdate) {
      this.cancelWake();
      this.frame = requestAnimationFrame(this.draw);
      return;
    }
    const delay = this.demand.delay();
    if (delay !== undefined && this.wake === undefined)
      this.wake = setTimeout(() => {
        this.wake = undefined;
        this.scheduleFrame();
      }, Math.ceil(delay));
  }
  private cancelWake() {
    clearTimeout(this.wake);
    this.wake = undefined;
  }
  private draw = () => {
    this.frame = 0;
    this.renderFlag.needsUpdate = false;
    this.demand.before();
    const w = this.canvas.clientWidth,
      h = this.canvas.clientHeight;
    if (!w || !h) return;
    const size = this.renderer.getSize(new THREE.Vector2());
    if (size.x !== w || size.y !== h) {
      this.renderer.setSize(w, h, false);
      this.camera.aspect = w / h;
      this.camera.updateProjectionMatrix();
    }
    if (import.meta.env.VITE_GIM_GPU_DIAGNOSTICS === "1") {
      this.canvas.dispatchEvent(
        new CustomEvent("gim-before-gpu-frame", {
          bubbles: true,
          detail: { scene: this.scene, renderer: this.renderer },
        }),
      );
    }
    this.renderer.render(this.scene, this.camera);
    const allocated =
      this.renderer.info.memory.geometries + this.renderer.info.memory.textures;
    if (allocated !== this.resources) {
      this.resources = allocated;
      const gl = this.renderer.getContext();
      if (gl.isContextLost() || gl.getError() === gl.OUT_OF_MEMORY) {
        this.graphicsUnavailable?.();
        return;
      }
    }
    this.demand.after();
    this.rendered?.(++this.frameCount);
    const { calls, triangles } = this.renderer.info.render;
    if (!this.first && triangles > 0) {
      this.first = true;
      this.drawn({ calls, triangles });
    }
    this.scheduleFrame();
  };
  setPaused(paused: boolean) {
    this.paused = paused;
    if (paused) {
      this.cancelWake();
      cancelAnimationFrame(this.frame);
      this.frame = 0;
    } else this.invalidate();
  }
  cameraView(): CameraView {
    return {
      position: this.camera.position.toArray(),
      target: this.controls.target.toArray(),
      near: this.camera.near,
      far: this.camera.far,
    };
  }
  restoreView(view: CameraView, sceneBounds: THREE.Box3) {
    this.camera.position.fromArray(view.position);
    this.controls.target.fromArray(view.target);
    this.camera.near = view.near;
    this.camera.far = Math.max(view.far, this.sceneFar(sceneBounds));
    this.camera.updateProjectionMatrix();
    this.controls.update();
    this.invalidate();
  }
  fitOverview(box: THREE.Box3, sceneBounds = box) {
    this.fit(box, sceneBounds, overviewDirection);
  }
  fit(
    box: THREE.Box3,
    sceneBounds: THREE.Box3,
    direction = this.camera.position
      .clone()
      .sub(this.controls.target)
      .normalize(),
  ) {
    if (box.isEmpty()) return;
    const center = box.getCenter(new THREE.Vector3());
    const radius = Math.max(
      0.005,
      box.getSize(new THREE.Vector3()).length() / 2,
    );
    const aspect =
      this.canvas.clientWidth / Math.max(1, this.canvas.clientHeight);
    const angle = Math.atan(
      Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2)) *
        Math.min(1, aspect),
    );
    const distance = (radius * 1.1) / Math.max(0.05, Math.sin(angle));
    this.camera.position.copy(center).addScaledVector(direction, distance);
    this.camera.near = Math.max(0.002, distance / 1000);
    this.camera.far = Math.max(
      distance + radius * 12 + 50,
      this.sceneFar(sceneBounds),
    );
    this.camera.updateProjectionMatrix();
    this.controls.target.copy(center);
    this.controls.update();
    this.invalidate();
  }
  extendSceneDepth(bounds: THREE.Box3) {
    const far = this.sceneFar(bounds);
    if (far <= this.camera.far) return false;
    this.camera.far = far;
    this.camera.updateProjectionMatrix();
    this.invalidateScene();
    return true;
  }
  private sceneFar(bounds: THREE.Box3) {
    if (bounds.isEmpty()) return 0;
    const distance = this.camera.position.distanceTo(
      bounds.getCenter(new THREE.Vector3()),
    );
    return distance + bounds.getSize(new THREE.Vector3()).length() / 2 + 50;
  }
  ray(x: number, y: number) {
    const box = this.canvas.getBoundingClientRect();
    const ray = new THREE.Raycaster();
    ray.setFromCamera(
      new THREE.Vector2(
        ((x - box.left) * 2) / box.width - 1,
        1 - ((y - box.top) * 2) / box.height,
      ),
      this.camera,
    );
    return ray;
  }
  dispose() {
    this.ended = true;
    this.demand.dispose();
    this.cancelWake();
    cancelAnimationFrame(this.frame);
    this.observer.disconnect();
    this.controls.dispose();
    this.scene.clear();
    this.renderer.dispose();
    if (!this.renderer.getContext().isContextLost())
      this.renderer.forceContextLoss();
    return {
      memory: { ...this.renderer.info.memory },
      contextLost: this.renderer.getContext().isContextLost(),
    };
  }
}

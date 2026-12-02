import { Matrix4, Vector3 } from 'three';
import type { OrthoPerspectiveCamera } from '@thatopen/components';
import type { ViewerContext } from '../viewerEngine.js';
import { cameraPoseHub } from '../cameraPoseHub.js';
import type { ViewerNavigationCommands } from '../../shared/viewerNavigationCommands.js';
import {
  patrolProfile as profile,
  walkStep,
  type NavigationQueryPort,
  type PatrolPose,
} from '@gim/patrol-core/navigation';

/** The owner stops the RAF whenever movement settles. RenderDemand is notified by the camera hub. */
export class FirstPersonController {
  private readonly hub;
  private readonly keys = new Set<string>();
  private readonly events = new AbortController();
  private readonly camera: OrthoPerspectiveCamera;
  private owner?: ReturnType<ReturnType<typeof cameraPoseHub>['claim']>;
  readonly tickMs: number[] = [];
  ticks = 0;
  capped = 0;
  private frame = 0;
  private stamp = 0;
  private accumulator = 0;
  private yaw = 0;
  private pitch = 0;
  private drag?: number;
  private dragX = 0;
  private dragY = 0;
  private inputEpoch = 0;
  private dx = 0;
  private dy = 0;
  readonly feet: Vector3;
  private sourceId: string;
  private browseNear?: number;
  private walkingNear?: number;
  constructor(
    ctx: ViewerContext,
    private canvas: HTMLCanvasElement,
    private commands: ViewerNavigationCommands,
    private nav: NavigationQueryPort,
    private sourceFrame: Matrix4,
    start: PatrolPose,
    private generation: number,
    private valid: () => boolean,
  ) {
    this.hub = cameraPoseHub(ctx);
    this.camera = ctx.world.camera as OrthoPerspectiveCamera;
    this.feet = start.feet.clone();
    this.sourceId = start.sourceId;
    this.commands.estimated = !!start.estimated;
    this.yaw = start.yaw;
    this.pitch = start.pitch;
    const { signal } = this.events;
    window.addEventListener('keydown', (e) => this.handleKey(e, true), { signal });
    window.addEventListener('keyup', (e) => this.handleKey(e, false), { signal });
    canvas.addEventListener(
      'pointerdown',
      (e) => {
        if (commands.mode === 'walking' && commands.dragLook && e.button === 0) {
          this.drag = e.pointerId;
          this.dragX = e.clientX;
          this.dragY = e.clientY;
          canvas.setPointerCapture?.(e.pointerId);
          e.preventDefault();
        }
      },
      { signal },
    );
    canvas.addEventListener(
      'pointermove',
      (e) => {
        if (
          this.drag !== e.pointerId ||
          commands.mode !== 'walking' ||
          document.pointerLockElement === canvas
        )
          return;
        this.dx += e.clientX - this.dragX;
        this.dy += e.clientY - this.dragY;
        this.dragX = e.clientX;
        this.dragY = e.clientY;
        this.wake();
      },
      { signal },
    );
    const release = () => {
      this.drag = undefined;
    };
    canvas.addEventListener('lostpointercapture', release, { signal });
    canvas.addEventListener('pointerup', release, { signal });
    canvas.addEventListener('pointercancel', release, { signal });
    document.addEventListener(
      'mousemove',
      (e) => {
        if (commands.mode === 'walking' && document.pointerLockElement === canvas) {
          this.dx += e.movementX;
          this.dy += e.movementY;
          this.wake();
        }
      },
      { signal },
    );
    document.addEventListener(
      'pointerlockchange',
      () => {
        if (document.pointerLockElement === canvas) {
          if (commands.mode !== 'walking') {
            document.exitPointerLock();
            return;
          }
          commands.dragLook = false;
          commands.set('walking');
        } else if (commands.mode === 'walking' && !commands.dragLook) commands.execute?.('pause');
      },
      { signal },
    );
    const blur = () => {
      if (commands.mode === 'walking') commands.execute?.('pause');
    };
    window.addEventListener('blur', blur, { signal });
    document.addEventListener(
      'visibilitychange',
      () => {
        if (document.hidden) blur();
      },
      { signal },
    );
  }
  private handleKey(e: KeyboardEvent, down: boolean) {
    if (e.ctrlKey || e.altKey || e.metaKey || e.isComposing) return;
    if (e.code === 'KeyF' && this.commands.mode === 'inspecting' && !this.commands.measuring) {
      if (
        e.target instanceof Element &&
        e.target.closest(
          'input, textarea, select, [contenteditable]:not([contenteditable="false"])',
        )
      )
        return;
      e.preventDefault();
      if (down && !e.repeat) this.commands.execute?.('resume');
      return;
    }
    if (this.commands.mode !== 'walking') return;
    if (
      !['KeyW', 'KeyA', 'KeyS', 'KeyD', 'ShiftLeft', 'ShiftRight', 'KeyF', 'KeyE'].includes(e.code)
    )
      return;
    e.preventDefault();
    if (e.code === 'KeyE') {
      if (down && !e.repeat) this.commands.execute?.('door');
      return;
    }
    if (e.code === 'KeyF') {
      if (down && !e.repeat) this.commands.execute?.('inspect');
      return;
    }
    if (down) this.keys.add(e.code);
    else this.keys.delete(e.code);
    this.wake();
  }
  takeCamera() {
    this.owner = this.hub.claim('patrol', this.generation, this.restoreNear);
    const camera = this.camera.threePersp;
    this.browseNear ??= camera.near;
    // Keep even the corners of the near plane inside the walker's wall clearance.
    const tangent = Math.tan((camera.getEffectiveFOV() * Math.PI) / 360);
    const diagonal = Math.hypot(1, tangent, tangent * camera.aspect);
    camera.near =
      Math.min(0.04, profile.radius / (2 * diagonal)) * this.sourceFrame.getMaxScaleOnAxis();
    this.walkingNear = camera.near;
    camera.updateProjectionMatrix();
    this.camera.controls.enabled = false;
    this.apply();
  }
  walk() {
    this.commands.dragLook = true;
    this.commands.set('walking', '开始巡视');
    this.canvas.tabIndex = 0;
    this.canvas.focus({ preventScroll: true });
    const epoch = ++this.inputEpoch;
    const fallback = () => {
      if (epoch !== this.inputEpoch || !this.valid() || this.commands.mode !== 'walking') return;
      if (!document.hasFocus() || document.activeElement !== this.canvas) {
        this.commands.execute?.('pause');
        return;
      }
      this.commands.dragLook = true;
      this.commands.set('walking', '');
    };
    try {
      if (this.canvas.requestPointerLock) {
        const request = this.canvas.requestPointerLock();
        Promise.resolve(request).then(() => {
          if (document.pointerLockElement !== this.canvas) fallback();
        }, fallback);
      } else fallback();
    } catch {
      fallback();
    }
  }
  private apply() {
    if (!this.owner || !this.valid()) return;
    this.hub.write(this.owner, () => {
      const cam = this.camera.threePersp;
      cam.position
        .copy(this.feet)
        .add(new Vector3(0, 0, profile.eyeHeight))
        .applyMatrix4(this.sourceFrame);
      cam.up.set(0, 0, 1).transformDirection(this.sourceFrame);
      const c = Math.cos(this.pitch);
      const forward = new Vector3(
        Math.sin(this.yaw) * c,
        Math.cos(this.yaw) * c,
        Math.sin(this.pitch),
      ).transformDirection(this.sourceFrame);
      cam.lookAt(forward.add(cam.position));
      cam.updateMatrixWorld();
    });
  }
  retryMovement() {
    if (this.keys.size) this.wake();
  }
  private wake() {
    if (!this.frame && this.commands.mode === 'walking') {
      if (!this.stamp) this.stamp = performance.now();
      this.frame = requestAnimationFrame(this.tick);
    }
  }
  private tick = (now: number) => {
    this.frame = 0;
    if (!this.valid()) {
      this.commands.execute?.('pause');
      return;
    }
    if (this.commands.mode !== 'walking') return;
    if (this.accumulator + (now - this.stamp) / 1000 > 5 / 60) this.capped++;
    this.accumulator = Math.min(this.accumulator + (now - this.stamp) / 1000, 5 / 60);
    this.stamp = now;
    let changed = !!(this.dx || this.dy);
    this.yaw += this.dx * 0.002;
    this.pitch = Math.max(-1.5, Math.min(1.5, this.pitch - this.dy * 0.002));
    this.dx = this.dy = 0;
    const x = Number(this.keys.has('KeyD')) - Number(this.keys.has('KeyA'));
    const y = Number(this.keys.has('KeyW')) - Number(this.keys.has('KeyS'));
    let advance = !!(x || y);
    const speed =
      this.keys.has('ShiftLeft') || this.keys.has('ShiftRight') ? profile.fast : profile.walk;
    const delta = new Vector3(
      x * Math.cos(this.yaw) + y * Math.sin(this.yaw),
      y * Math.cos(this.yaw) - x * Math.sin(this.yaw),
      0,
    )
      .normalize()
      .multiplyScalar(speed / 60);
    while (advance && this.accumulator + 1e-10 >= 1 / 60) {
      const started = performance.now();
      this.accumulator -= 1 / 60;
      const result = walkStep(this.nav, this.feet, delta);
      if ('reason' in result) {
        this.commands.set('walking', result.reason, !!result.estimated);
        advance = false;
      } else {
        this.feet.copy(result.feet);
        this.sourceId = result.sourceId;
        changed = true;
        this.commands.set('walking', '', !!result.estimated);
      }
      this.tickMs[this.ticks++ % 4096] = performance.now() - started;
    }
    if (changed) this.apply();
    if (advance) this.wake();
    else {
      this.stamp = 0;
      this.accumulator = 0;
    }
  };
  position(): PatrolPose {
    return { feet: this.feet.clone(), sourceId: this.sourceId, yaw: this.yaw, pitch: this.pitch };
  }
  relocate(pose: PatrolPose) {
    this.feet.copy(pose.feet);
    this.yaw = pose.yaw;
    this.pitch = pose.pitch;
    this.sourceId = pose.sourceId;
    this.commands.estimated = !!pose.estimated;
    this.apply();
  }
  stop() {
    this.inputEpoch++;
    cancelAnimationFrame(this.frame);
    this.frame = 0;
    this.stamp = this.accumulator = 0;
    this.keys.clear();
    this.dx = this.dy = 0;
    if (this.drag !== undefined && this.canvas.hasPointerCapture?.(this.drag))
      this.canvas.releasePointerCapture(this.drag);
    this.drag = undefined;
    if (document.pointerLockElement === this.canvas) document.exitPointerLock();
  }
  dispose() {
    this.events.abort();
    this.stop();
    this.restoreNear();
  }
  private restoreNear = () => {
    if (this.browseNear === undefined) return;
    if (this.camera.threePersp.near === this.walkingNear) {
      this.camera.threePersp.near = this.browseNear;
      this.camera.threePersp.updateProjectionMatrix();
    }
    this.browseNear = undefined;
  };
}

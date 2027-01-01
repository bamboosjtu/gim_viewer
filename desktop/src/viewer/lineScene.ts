import { reportBackgroundError } from '../utils/backgroundErrors.js';
import * as T from 'three';
import { mountScene } from '@gim/powerline-viewer';
import type { LineInput, Sources } from '@gim/powerline-viewer/switch';
import { getViewerRuntime } from './viewerRuntime.js';
import { requestViewerRender } from './demandRendering.js';

export async function openLineScene(
  container: HTMLElement,
  panel: HTMLElement,
  input: LineInput,
  sources: Sources,
  signal: AbortSignal,
  exit: () => void,
) {
  const { ctx } = await getViewerRuntime(container);
  const renderer = ctx.world.renderer?.three;
  if (!renderer) throw Error('WebGL 不可用');
  const canvas = renderer.domElement;
  if (signal.aborted) {
    if (!container.classList.contains('has-3d-tools')) canvas.style.display = 'none';
    throw Error('已取消');
  }
  const grid = ctx.referenceGrid,
    visible = grid?.visible;
  const control = ctx.world.camera.controls;
  const eye = control?.getPosition(new T.Vector3()),
    target = control?.getTarget(new T.Vector3());
  const original = ctx.world.camera.three as T.PerspectiveCamera | T.OrthographicCamera,
    near = original.near,
    far = original.far,
    zoom = original.zoom;
  const restore = () => {
    canvas.removeEventListener('webglcontextlost', exit);
    canvas.style.display = 'none';
    if (grid) grid.visible = !!visible;
    original.near = near;
    original.far = far;
    original.zoom = zoom;
    original.updateProjectionMatrix();
    if (eye && target)
      control
        ?.setLookAt(eye.x, eye.y, eye.z, target.x, target.y, target.z, false)
        .catch(reportBackgroundError);
    requestViewerRender(ctx);
  };
  if (grid) grid.visible = false;
  canvas.style.display = 'block';
  canvas.addEventListener('webglcontextlost', exit);
  try {
    const display = mountScene(sceneHost(ctx, canvas), panel, input, sources, signal);
    return {
      focus: (id: string) => display.focus(id),
      dispose() {
        display.dispose();
        restore();
      },
    };
  } catch (e) {
    restore();
    throw e;
  }
}

function sceneHost(
  ctx: Awaited<ReturnType<typeof getViewerRuntime>>['ctx'],
  canvas: HTMLCanvasElement,
): Parameters<typeof mountScene>[0] {
  const camera = () => ctx.world.camera.three as T.PerspectiveCamera | T.OrthographicCamera;
  const control = ctx.world.camera.controls;
  return {
    scene: ctx.world.scene.three,
    canvas,
    camera,
    observeDistance(listener) {
      const update = () => listener(control?.distance ?? 0);
      control?.addEventListener('update', update);
      return () => control?.removeEventListener('update', update);
    },
    remember() {
      const a = control?.getPosition(new T.Vector3(), false),
        b = control?.getTarget(new T.Vector3(), false),
        z = camera().zoom;
      return () => {
        if (a && b) {
          control?.setLookAt(a.x, a.y, a.z, b.x, b.y, b.z, false).catch(reportBackgroundError);
          control?.zoomTo(z, false).catch(reportBackgroundError);
        }
      };
    },
    invalidate: () => requestViewerRender(ctx),
    look(eye, center, distance) {
      const cam = camera();
      cam.near = 0.1;
      cam.far = Math.max(200000, distance * 4);
      if (cam instanceof T.OrthographicCamera)
        control?.zoomTo((cam.top - cam.bottom) / distance, false).catch(reportBackgroundError);
      cam.updateProjectionMatrix();
      control
        ?.setLookAt(eye.x, eye.y, eye.z, center.x, center.y, center.z, false)
        .catch(reportBackgroundError);
    },
  };
}

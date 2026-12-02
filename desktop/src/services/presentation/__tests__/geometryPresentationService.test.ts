import { expect, it, vi } from 'vitest';
import {
  BoxGeometry,
  Group,
  Mesh,
  MeshBasicMaterial,
  PerspectiveCamera,
  Scene,
  type WebGLRenderer,
} from 'three';
import { perfProductMomentSnapshot, perfReset } from '../../../utils/perfTimings.js';
import { AppState } from '../../../app/state.js';
import type { ViewerContext } from '../../../viewer/viewerEngine.js';
import { observeFirstGeometry } from '../geometryPresentationService.js';

const viewer = vi.hoisted(() => ({ observe: vi.fn(), dispose: vi.fn(), watch: vi.fn() }));
vi.mock('../../../viewer/modelPresentation.js', () => ({
  observeModelPresentation: viewer.observe,
}));

it('releases frame observation on session cancellation and ignores an already queued draw', async () => {
  const state = new AppState(),
    session = state.activateProject(1, 'a');
  const scope = state.sessionScope(session);
  const presented = vi.fn();
  let draw!: () => void;
  viewer.observe.mockImplementation((_ctx, _current, onPresented: () => void) => {
    draw = onPresented;
    return { watch: viewer.watch, dispose: viewer.dispose };
  });
  await observeFirstGeometry(state, {} as ViewerContext, {} as never, session, presented);
  expect(viewer.watch).toHaveBeenCalledOnce();
  scope.dispose();
  await vi.waitFor(() => expect(viewer.dispose).toHaveBeenCalledOnce());
  draw();
  expect(presented).not.toHaveBeenCalled();
});

it('records the first visible milestone only after a model draw in a visible viewport has finished its frame', async () => {
  const { observeModelPresentation } = await vi.importActual<
    typeof import('../../../viewer/modelPresentation.js')
  >('../../../viewer/modelPresentation.js');
  viewer.observe.mockImplementationOnce(observeModelPresentation);
  const state = new AppState(),
    session = state.activateProject(2, 'visible-frame');
  perfReset();
  function frameEvent() {
    const listeners = new Set<() => void>();
    return {
      add: (cb: () => void) => listeners.add(cb),
      remove: (cb: () => void) => listeners.delete(cb),
      emit: () => {
        for (const cb of listeners) cb();
      },
    };
  }
  const scene = new Scene(),
    root = new Group(),
    mesh = new Mesh(new BoxGeometry(), new MeshBasicMaterial());
  scene.add(root);
  root.add(mesh);
  const canvas = document.createElement('canvas');
  canvas.getBoundingClientRect = () => new DOMRect(0, 0, 320, 200);
  const renderer = {
    three: { domElement: canvas },
    onBeforeUpdate: frameEvent(),
    onAfterUpdate: frameEvent(),
    onDisposed: frameEvent(),
  };
  const ctx = { world: { renderer, scene: { three: scene } } } as unknown as ViewerContext;
  const moment = () => perfProductMomentSnapshot().firstVisibleGeometryReady;
  const draw = () =>
    mesh.onAfterRender(
      renderer.three as WebGLRenderer,
      scene,
      new PerspectiveCamera(),
      mesh.geometry,
      mesh.material,
      root,
    );
  try {
    await observeFirstGeometry(state, ctx, root, session);
    renderer.onBeforeUpdate.emit();
    renderer.onAfterUpdate.emit();
    expect(moment()).toBeNull();
    mesh.visible = false;
    renderer.onBeforeUpdate.emit();
    draw();
    renderer.onAfterUpdate.emit();
    expect(moment()).toBeNull();
    mesh.visible = true;
    renderer.onBeforeUpdate.emit();
    draw();
    expect(moment()).toBeNull();
    renderer.onAfterUpdate.emit();
    expect(moment()?.meta).toMatchObject({
      scope: 'in-viewport-model-draw-submitted',
      gpuCompletionWaited: false,
    });
    expect(perfProductMomentSnapshot().navigationUiReady).toBeNull();
  } finally {
    state.sessionScope(session).dispose();
    mesh.geometry.dispose();
    mesh.material.dispose();
    perfReset();
  }
});

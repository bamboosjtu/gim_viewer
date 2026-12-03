import {
  RenderDemand,
  observeFragmentVisualChanges as observeTiles,
} from '@gim/gim-primitives/geometry/renderDemand.js';
export { RenderDemand };
import { cameraPoseHub } from './cameraPoseHub.js';
import type * as THREE from 'three';
import type { ViewerContext } from './viewerEngine.js';
import type { OrthoPerspectiveCamera, SimpleRenderer } from '@thatopen/components';

type RequestRender = (urgent?: boolean) => void;
const owners = new WeakMap<object, RequestRender>();

/** In-place visual changes have no Three.js tree event. Removed objects have no owner. */
export function requestObjectRender(object: object | null | undefined, urgent = true): void {
  if (object) owners.get(object)?.(urgent);
}
export function requestViewerRender(ctx: ViewerContext): void {
  requestObjectRender(ctx.world?.scene?.three);
}
export function setRenderVisibility<T extends { visible: boolean }>(
  object: T,
  visible: boolean,
  urgent = true,
): void {
  if (object.visible === visible) return;
  object.visible = visible;
  requestObjectRender(object, urgent);
}

/** Subscribe once per attached subtree, never enumerate the scene in the frame loop.
 * Public Object3D events preserve additions/removals by DEV, IFC, outlines and grids. */
export function observeSceneChanges(scene: THREE.Object3D, request: RequestRender): () => void {
  const observed = new Set<THREE.Object3D>();
  const added = (event: { target?: THREE.Object3D; child: THREE.Object3D }) => {
    if (!event.child) {
      request(true);
      return;
    }
    if (watch(event.child)) request(event.target === scene);
  };
  const removed = (event: { target?: THREE.Object3D; child: THREE.Object3D }) => {
    if (!event.child) {
      request(true);
      return;
    }
    let affectsFrame = false;
    event.child.traverse((object) => {
      affectsFrame ||= object.type !== 'Group';
      detach(object);
    });
    if (affectsFrame) request(event.target === scene);
  };
  function watch(root: THREE.Object3D) {
    let affectsFrame = false;
    root.traverse((object) => {
      affectsFrame ||= object.type !== 'Group';
      if (observed.has(object)) return;
      observed.add(object);
      owners.set(object, request);
      object.addEventListener('childadded', added);
      object.addEventListener('childremoved', removed);
    });
    return affectsFrame;
  }
  function detach(object: THREE.Object3D) {
    object.removeEventListener('childadded', added);
    object.removeEventListener('childremoved', removed);
    if (owners.get(object) === request) owners.delete(object);
    observed.delete(object);
  }
  watch(scene);
  return () => {
    for (const object of observed) detach(object);
  };
}

interface FragmentVisualModel {
  object: THREE.Object3D;
  tiles: ReadonlyMap<unknown, THREE.Mesh>;
  onViewUpdated: { add(callback: () => void): void; remove(callback: () => void): void };
}
export function observeFragmentVisualChanges(
  model: FragmentVisualModel,
  request: () => void = () => requestObjectRender(model.object, false),
) {
  return observeTiles(model, request);
}

export function installDemandRendering(ctx: ViewerContext, renderer: SimpleRenderer): () => void {
  const demand = new RenderDemand(renderer);
  const request = () => demand.request(true);
  const unwatch = observeSceneChanges(ctx.world.scene.three, demand.request);
  const camera = ctx.world.camera as OrthoPerspectiveCamera;
  const hub = cameraPoseHub(ctx);
  const unsubscribe = hub.subscribe(request);
  const projectionChanged = () => {
    hub.publish(hub.current);
    request();
  };
  camera.projection.onChanged.add(projectionChanged);
  camera.onAspectUpdated.add(projectionChanged);
  ctx.world.onBeforeUpdate.add(demand.tick);
  renderer.onBeforeUpdate.add(demand.before);
  renderer.onAfterUpdate.add(demand.after);
  renderer.onResize.add(request);
  renderer.onClippingPlanesUpdated.add(request);
  const canvas = renderer.three.domElement;
  canvas.addEventListener('webglcontextrestored', request);
  document.addEventListener('visibilitychange', request);
  window.addEventListener('focus', request);
  const dispose = () => {
    demand.dispose();
    unwatch();
    unsubscribe();
    camera.projection.onChanged.remove(projectionChanged);
    camera.onAspectUpdated.remove(projectionChanged);
    ctx.world.onBeforeUpdate.remove(demand.tick);
    renderer.onBeforeUpdate.remove(demand.before);
    renderer.onAfterUpdate.remove(demand.after);
    renderer.onResize.remove(request);
    renderer.onClippingPlanesUpdated.remove(request);
    canvas.removeEventListener('webglcontextrestored', request);
    document.removeEventListener('visibilitychange', request);
    window.removeEventListener('focus', request);
    renderer.onDisposed.remove(dispose);
  };
  renderer.onDisposed.add(dispose);
  demand.request(true);
  return dispose;
}

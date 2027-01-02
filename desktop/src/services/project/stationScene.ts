export { mayRestoreStation } from '../../infrastructure/cache/stationScene.js';
export { targetsFor } from './stationDetail.js';
import { GEOMETRY_CACHE_VERSION } from '@gim/contracts-native';
import { stationPaletteCacheSuffix } from '@gim/gim-primitives/geometry/stationPalette.js';
import { DEV_SHAPE_POLICY } from '../../infrastructure/cache/devLodIdentity.js';
import { peekViewerRuntime } from '../../viewer/viewerRuntime.js';
import type { SessionScope } from '../../shared/sessionScope.js';
import type { AppState } from '../../app/state.js';
import type { Pose, SceneSource } from '../../shared/stationScene.js';
import { reportBackgroundError } from '../../utils/backgroundErrors.js';
export function keyFor(scope: SessionScope) {
  const { projectId, sourceSha256, matrixMode } = scope.session;
  if (projectId == null || !sourceSha256 || localStorage.getItem('GIM_COORD_OFFSET')) return;
  const fine = localStorage.getItem('gim-station-fine') === '1';
  return {
    projectId,
    fine,
    identity: JSON.stringify([
      'station-v1-projected-openings-source-focus',
      fine,
      GEOMETRY_CACHE_VERSION,
      DEV_SHAPE_POLICY,
      sourceSha256,
      matrixMode,
      stationPaletteCacheSuffix(),
    ]),
  };
}
export function spawnSceneWorker() {
  return new Worker(new URL('./stationScene.worker.ts', import.meta.url), { type: 'module' });
}
export function applyScenePick(state: AppState, scope: SessionScope, source: SceneSource) {
  if (!scope.isCurrent()) return;
  const request = state.selection.beginSelection(null, 'viewport');
  void import('../engineering/engineeringViewportSelection.js')
    .then((s) => {
      if (!scope.isCurrent() || !state.selection.isCurrentSelection(request)) return;
      if (source.kind === 'dev')
        return s.selectEngineeringDevPick(state, source.placement.root, source, request);
      return s.selectEngineeringIfcPick(state, source.modelId, source.expressId, request);
    })
    .catch(reportBackgroundError);
}
export function applyScenePose(scope: SessionScope, pose: Pose) {
  const viewer = peekViewerRuntime();
  if (!viewer) return;
  return viewer
    .then(({ ctx }) => {
      if (!scope.isCurrent()) return;
      const [x, y, z] = pose.eye,
        [a, b, c] = pose.target;
      return ctx.world.camera.controls?.setLookAt(x, y, z, a, b, c, false);
    })
    .catch(reportBackgroundError);
}

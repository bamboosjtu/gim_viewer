import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { SessionScope } from '../../shared/sessionScope.js';
import type { AppState } from '../../app/state.js';
import type { ProjectLoadSession } from '../../shared/projectSession.js';
import { startStationScene } from '../stationScene.js';
import { perfReset, perfProductMomentSnapshot } from '../../utils/perfTimings.js';
const mocks = vi.hoisted(() => ({
  spawnSceneWorker: vi.fn(),
  keyFor: () => ({ projectId: 1, identity: 'p' }),

  applyScenePick: vi.fn(),
}));
vi.mock('../../services/project/stationScene.js', () => mocks);
let scope: SessionScope;
const transfer = HTMLCanvasElement.prototype.transferControlToOffscreen;
beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal('OffscreenCanvas', class {});
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  );
  HTMLCanvasElement.prototype.transferControlToOffscreen = vi.fn(() => ({}) as OffscreenCanvas);
  scope = new SessionScope(
    { projectId: 1 } as ProjectLoadSession,
    () => true,
    () => {},
  );
});
afterEach(() => {
  scope.dispose();
  vi.unstubAllGlobals();
  HTMLCanvasElement.prototype.transferControlToOffscreen = transfer;
});
function fixture(partial = 0) {
  const worker = {
    postMessage: vi.fn(),
    terminate: vi.fn(),
    onmessage: (_event: { data: unknown }) => {},
  };
  mocks.spawnSceneWorker.mockReturnValue(worker);
  const state = {
    currentProjectType: 'substation',
    viewState: {},
    engineering: { status: 'ready', buildPending: false },
    ifc: { loadedModels: new Map(), attachmentDigests: new Map() },
    ifcLoading: { pending: false },
    currentIfcEntries: [],
    sourceGeometry: { catalog: null },
    deviceLodRuntime: {
      diagnostics: {
        pending: 0,
        baseRepresentationsSettled: true,
        viewPendingOccurrences: 0,
        partialOccurrences: partial,
      },
    },
  } as unknown as AppState;
  const parent = document.createElement('div');
  const opening = startStationScene(state, scope, parent);
  if (opening)
    opening.catch((e) => {
      throw e;
    });
  return { parent, worker, state };
}
const shown = {
  type: 'shown',
  scene: { triangles: 3, ifcFiles: 0, devRoots: 1, bytes: 1024 },
  draws: 1,
  pose: { eye: [1, 2, 3], target: [0, 0, 0] },
};
it('refuses a late cache hit after project replacement', () => {
  const { worker, parent } = fixture();
  scope.dispose();
  worker.onmessage({ data: shown });
  expect(worker.terminate).toHaveBeenCalledOnce();
  expect(parent.childElementCount).toBe(0);
});
it('requires the physical directory before publication', () => {
  const { worker, parent } = fixture(1);
  worker.onmessage({ data: { type: 'miss' } });
  expect(mocks.spawnSceneWorker).toHaveBeenCalledOnce();
  expect(parent.childElementCount).toBe(0);
});
it('presents a real page without falsely completing the scene and releases it on a late failure', () => {
  perfReset();
  const { worker, parent, state } = fixture();
  document.body.append(parent);
  const width = vi.spyOn(HTMLCanvasElement.prototype, 'clientWidth', 'get').mockReturnValue(400);
  const height = vi.spyOn(HTMLCanvasElement.prototype, 'clientHeight', 'get').mockReturnValue(300);
  try {
    worker.onmessage({ data: { type: 'preview', draws: 0 } });
    expect(parent.childElementCount).toBe(0);
    worker.onmessage({ data: { type: 'preview', draws: 1 } });
    expect(parent.querySelector('canvas')?.isConnected).toBe(true);
    expect(perfProductMomentSnapshot().firstGeometryReady).not.toBeNull();
    expect(perfProductMomentSnapshot().interactive).toBeNull();
    expect(state.viewState.station).toBeUndefined();
    worker.onmessage({ data: { type: 'failed', reason: 'bad page' } });
    expect(parent.childElementCount).toBe(0);
    expect(parent.classList.contains('station-quick-active')).toBe(false);
    expect(worker.terminate).toHaveBeenCalledOnce();
  } finally {
    width.mockRestore();
    height.mockRestore();
    parent.remove();
    perfReset();
  }
});
it('keeps an adopted scene on sidebar clicks and disposes it before opening other tools', () => {
  const { worker, parent, state } = fixture(1);
  state.engineering.treeStatus = 'ready';
  worker.onmessage({
    data: { ...shown, scene: { ...shown.scene, directory: { counts: { partialOccurrences: 1 } } } },
  });
  expect(state.viewState.station?.directory.counts.partialOccurrences).toBe(1);
  document.dispatchEvent(new Event('pointerdown'));
  expect(parent.querySelector('.station-quick-view')).toBeTruthy();
  const open = vi.fn((pose: unknown) => {
    expect(pose).toEqual(shown.pose);
    expect(worker.terminate).toHaveBeenCalledOnce();
    expect(state.viewState.station).toBeUndefined();
  });
  state.viewState.station!.openTools = open;
  const button = parent.querySelector('button')!;
  button.disabled = false;
  button.click();
  expect(open).toHaveBeenCalledOnce();
});

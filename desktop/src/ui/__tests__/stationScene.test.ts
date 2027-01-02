import { AppState } from '../../app/state.js';
import { setupSelectionToolbar } from '../selectionToolbar.js';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { SessionScope } from '../../shared/sessionScope.js';
import type { ProjectLoadSession } from '../../shared/projectSession.js';
import { startStationScene } from '../stationScene.js';
import { perfReset, perfProductMomentSnapshot } from '../../utils/perfTimings.js';
const mocks = vi.hoisted(() => ({
  spawnSceneWorker: vi.fn(),
  mayRestoreStation: vi.fn(() => Promise.resolve(true)),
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
async function fixture(partial = 0) {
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
  await Promise.resolve();
  return { parent, worker, state };
}
const shown = {
  type: 'shown',
  scene: { triangles: 3, ifcFiles: 0, devRoots: 1, bytes: 1024 },
  draws: 1,
  pose: { eye: [1, 2, 3], target: [0, 0, 0] },
};
it('refuses a late cache hit after project replacement', async () => {
  const { worker, parent } = await fixture();
  scope.dispose();
  worker.onmessage({ data: shown });
  expect(worker.terminate).toHaveBeenCalledOnce();
  expect(parent.childElementCount).toBe(0);
});
it('avoids a reader, canvas transfer and visible cache controls on a cold open', async () => {
  mocks.mayRestoreStation.mockResolvedValueOnce(false);
  const { parent } = await fixture();
  expect(mocks.spawnSceneWorker).not.toHaveBeenCalled();
  expect(HTMLCanvasElement.prototype.transferControlToOffscreen).not.toHaveBeenCalled();
  expect(parent.childElementCount).toBe(0);
});
it('ignores a directory response after switching projects', async () => {
  let finish!: (ok: boolean) => void;
  mocks.mayRestoreStation.mockReturnValueOnce(
    new Promise<boolean>((resolve) => {
      finish = resolve;
    }),
  );
  const { parent } = await fixture();
  scope.dispose();
  finish(true);
  await Promise.resolve();
  expect(mocks.spawnSceneWorker).not.toHaveBeenCalled();
  expect(parent.childElementCount).toBe(0);
});
it('requires the physical directory before publication', async () => {
  const { worker, parent } = await fixture(1);
  worker.onmessage({ data: { type: 'miss' } });
  expect(mocks.spawnSceneWorker).toHaveBeenCalledOnce();
  expect(parent.childElementCount).toBe(0);
});
it('presents a real page without falsely completing the scene and releases it on a late failure', async () => {
  perfReset();
  HTMLCanvasElement.prototype.transferControlToOffscreen = function () {
    Object.defineProperties(this, { clientWidth: { value: 400 }, clientHeight: { value: 300 } });
    return {} as OffscreenCanvas;
  };
  const { worker, parent, state } = await fixture();
  document.body.append(parent);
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
    parent.remove();
    perfReset();
  }
});
it('keeps the cached scene on sidebar clicks and falls back automatically on a renderer failure', async () => {
  const { worker, parent, state } = await fixture(1);
  state.engineering.treeStatus = 'ready';
  worker.onmessage({
    data: { ...shown, scene: { ...shown.scene, directory: { counts: { partialOccurrences: 1 } } } },
  });
  expect(state.viewState.station?.directory.counts.partialOccurrences).toBe(1);
  document.dispatchEvent(new Event('pointerdown'));
  expect(parent.querySelector('.station-quick-view')).toBeTruthy();
  const open = vi.fn();
  state.viewState.station!.openTools = open;
  expect(parent.querySelector('button')).toBeNull();
  worker.onmessage({ data: { type: 'failed', reason: 'context lost' } });
  expect(state.viewState.station).toBeUndefined();
  expect(worker.terminate).toHaveBeenCalledOnce();
  expect(open).toHaveBeenCalledWith(shown.pose, undefined);
  expect(open).toHaveBeenCalledOnce();
});

it('keeps the original ribbon and routes its commands to the active renderer', async () => {
  const state = new AppState();
  state.currentProjectType = 'substation';
  const parent = document.createElement('div');
  parent.id = 'viewport';
  document.body.append(parent);
  const dispose = setupSelectionToolbar(state);
  try {
    const bar = parent.querySelector('#selection-toolbar');
    const worker = {
      postMessage: vi.fn(),
      terminate: vi.fn(),
      onmessage: (_e: { data: unknown }) => {},
    };
    mocks.spawnSceneWorker.mockReturnValue(worker);
    const opening = startStationScene(state, scope, parent);
    await Promise.resolve();
    worker.onmessage({ data: { ...shown, scene: { ...shown.scene, directory: { counts: {} } } } });
    await opening;
    const host = state.viewState.station!;
    const full = vi.fn();
    host.openTools = full;
    host.activateTools!();
    const button = (icon: string) =>
      parent.querySelector<HTMLButtonElement>('#selection-toolbar [data-icon="' + icon + '"]')!;
    expect(parent.querySelector('#selection-toolbar')).toBe(bar);
    expect(parent.classList.contains('has-3d-tools')).toBe(true);
    expect(parent.querySelector('.station-tools')).toBeNull();
    expect(parent.querySelectorAll('.viewer-ribbon-group')).toHaveLength(5);
    button('distance').click();
    expect(worker.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({ command: { action: 'mode', mode: 'distance' } }),
    );
    button('vertical').click();
    expect(worker.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({ command: expect.objectContaining({ action: 'slice', axis: 0 }) }),
    );
    button('home').click();
    expect(worker.postMessage).toHaveBeenCalledWith(expect.objectContaining({ mode: 'home' }));
    button('view').click();
    expect(bar?.querySelector('select[aria-label="选中设备精度"]')).toBeTruthy();
    button('box').click();
    expect(full).toHaveBeenCalledWith(shown.pose, { kind: 'startSection', shape: 'box' });
    expect(state.viewerCommands.available).toBe(false);
    expect(parent.querySelector('#selection-toolbar')).toBe(bar);
  } finally {
    scope.dispose();
    dispose();
    parent.remove();
  }
});

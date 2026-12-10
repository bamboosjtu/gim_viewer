import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MobileSessionTokens } from '../../app/mobileSessionTokens';
import type { MobileProjectHost } from '../mobileProjectController';
import { MobileProjectController } from '../mobileProjectController';

const bridge = vi.hoisted(() => ({
  listProjects: vi.fn(),
  deleteProject: vi.fn(),
  native: false,
}));
vi.mock('../../native/bridge', () => bridge);
const cache = vi.hoisted(() => ({ clearSemanticCache: vi.fn() }));
vi.mock('../semantic/cache', () => cache);

const project = {
  id: 'p1',
  name: '工程一',
  size: 1024,
  counts: {},
  parserVersion: 'v1',
  sourceMagic: 'GIMPKGT',
} as never;

function host(tokens = new MobileSessionTokens()) {
  const openModal = vi.fn(),
    bind = vi.fn(),
    notify = vi.fn();
  const values: MobileProjectHost = {
    tokens,
    parser: {} as never,
    imports: {
      isImporting: false,
      timings: [],
      beginImport: () => 1,
      progress: () => {},
      showImport: vi.fn(async () => {}),
      finishImport: () => {},
      finishNativeImport: () => {},
      pushTiming: () => {},
    },
    notify,
    runUiTask: vi.fn(),
    openModal,
    closeModal: vi.fn(),
    bind,
    showPluginManagement: vi.fn(async () => {}),
    persist: vi.fn(),
    activate: vi.fn(),
    clearProjectView: vi.fn(),
    currentProjectId: () => undefined,
    afterNativeSourceOpen: vi.fn(),
  };
  return { values, openModal, bind, notify, tokens };
}

beforeEach(() => {
  vi.stubGlobal('document', { querySelectorAll: () => [] });
  bridge.listProjects.mockReset();
  bridge.deleteProject.mockReset();
  cache.clearSemanticCache.mockReset();
  bridge.native = false;
});
afterEach(() => { vi.unstubAllGlobals(); });

describe('MobileProjectController session guards', () => {
  it('drops a project list that resolves after a newer session began', async () => {
    let resolve!: (projects: never[]) => void;
    bridge.listProjects.mockReturnValue(
      new Promise((done) => {
        resolve = done;
      }),
    );
    const fixture = host();
    const pending = new MobileProjectController(fixture.values).showProjects();
    fixture.tokens.session.invalidate();
    resolve([project]);
    await pending;
    expect(fixture.openModal).not.toHaveBeenCalled();
  });

  it('opens the current project list and binds the import entry', async () => {
    bridge.listProjects.mockResolvedValue([project]);
    const fixture = host();
    await new MobileProjectController(fixture.values).showProjects();
    expect(fixture.openModal).toHaveBeenCalledOnce();
    expect(fixture.bind).toHaveBeenCalledWith('import-project', expect.any(Function));
  });

  it('does not open the list while an import owns the shell', async () => {
    const fixture = host();
    Object.defineProperty(fixture.values.imports, 'isImporting', { value: true });
    await new MobileProjectController(fixture.values).showProjects();
    expect(bridge.listProjects).not.toHaveBeenCalled();
    expect(fixture.openModal).not.toHaveBeenCalled();
  });

  const station = { id: 'A', sha256: 'A', projectType: 'substation', sourceMagic: 'GIMPKGS', name: '变电工程 A', size: 10, counts: {} };

  it('gives stations and lines the same single-click open action and a direct delete button', async () => {
    bridge.listProjects.mockResolvedValue([station, project]);
    const buttons = [0, 1].map(i => ({ dataset: { open: String(i) }, onclick: () => {} }));
    vi.stubGlobal('document', { querySelectorAll: (s: string) => s === '[data-open]' ? buttons : [] });
    const fixture = host(), controller = new MobileProjectController(fixture.values);
    const route = vi.spyOn(controller, 'openProject').mockResolvedValue(undefined);
    await controller.showProjects();
    const html = fixture.openModal.mock.calls[0][1] as string;
    expect(html.match(/<button\b/g)).toHaveLength(4);
    for (const i of [0, 1]) {
      expect(html).toContain(`data-open="${i}" class="project-open"`);
      expect(html).toContain(`class="icon-button" data-delete="${i}"`);
    }
    expect(html).not.toMatch(/更多|重建|冷开|暖开/);
    buttons[0].onclick();
    buttons[0].onclick();
    buttons[1].onclick();
    expect(route.mock.calls).toEqual([[station], [station], [project]]);
    expect(cache.clearSemanticCache).not.toHaveBeenCalled();
  });

  it('clears the deleted station’s cache and render recovery marker only after confirmation', async () => {
    bridge.listProjects.mockResolvedValue([station]);
    const remove = { dataset: { delete: '0' }, onclick: () => {} };
    vi.stubGlobal('document', { querySelectorAll: (s: string) => s === '[data-delete]' ? [remove] : [] });
    const settings = new Map([['gim-mobile-render-state:A', 'lost'], ['gim-mobile-render-state:B', 'lost']]);
    vi.stubGlobal('localStorage', { removeItem: (key: string) => settings.delete(key) });
    const fixture = host(), controller = new MobileProjectController(fixture.values);
    await controller.showProjects();
    remove.onclick();
    expect(fixture.openModal.mock.lastCall?.[0]).toBe('删除本地工程');
    expect(bridge.deleteProject).not.toHaveBeenCalled();
    expect(cache.clearSemanticCache).not.toHaveBeenCalled();
    const confirm = fixture.bind.mock.calls.find(([id]) => id === 'delete-confirm')![1];
    confirm();
    await vi.mocked(fixture.values.runUiTask).mock.lastCall![0];
    expect(cache.clearSemanticCache.mock.calls).toEqual([['A']]);
    expect(bridge.deleteProject.mock.calls).toEqual([['A']]);
    expect([...settings.keys()]).toEqual(['gim-mobile-render-state:B']);
  });
});

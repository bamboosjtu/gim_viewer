import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MobileSessionTokens } from '../../app/mobileSessionTokens';
import type { MobileProjectHost } from '../mobileProjectController';
import { MobileProjectController } from '../mobileProjectController';

const bridge = vi.hoisted(() => ({
  listProjects: vi.fn(),
  deleteProject: vi.fn(),
  loadCache: vi.fn(),
  readEntries: vi.fn(),
  commit: vi.fn(),
  native: false,
}));
const source = vi.hoisted(() => ({
  beginSourceSession: vi.fn(),
  closeSourceSession: vi.fn(),
}));
vi.mock('../../native/projectSource', () => source);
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
      beginImport: () => tokens.beginImport(),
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
  function lines() {
    bridge.native = true;
    vi.stubGlobal('document', { getElementById: () => null });
    vi.stubGlobal('localStorage', { removeItem: vi.fn() });
    let generation = 0;
    source.beginSourceSession.mockImplementation(async (id: string) => ({
      id,
      sourceSha256: id,
      generation: ++generation,
    }));
    source.closeSourceSession.mockReset();
    const { values, tokens, notify } = host();
    const line = (id: string) =>
      ({ id, name: id, sha256: id, sourceSha256: id, sourceMagic: 'GIMPKGT' }) as never;
    let view: string | undefined;
    values.activate = (project) => {
      view = project.id;
    };
    values.clearProjectView = () => {
      view = undefined;
    };
    values.currentProjectId = () => view;
    const controller = new MobileProjectController(values);
    bridge.loadCache.mockReset().mockResolvedValueOnce(line('A'));
    return { controller, values, tokens, notify, line };
  }

  it.each(['cache', 'entries', 'parse', 'commit'])(
    'drops the previous map and failed line lease after a %s failure',
    async (stage) => {
      const { controller, values, notify, line } = lines();
      await controller.openProject(line('A'));
      const old = controller.pluginProject!;
      expect(old.project.projectId).toBe('A');
      const fail = Error('failed ' + stage);
      if (stage === 'cache') bridge.loadCache.mockRejectedValueOnce(fail);
      else if (stage === 'entries') bridge.readEntries.mockRejectedValueOnce(fail);
      else {
        bridge.readEntries.mockResolvedValueOnce([]);
        const parse = vi.fn();
        if (stage === 'parse') parse.mockRejectedValueOnce(fail);
        else {
          parse.mockResolvedValueOnce(line('B'));
          bridge.commit.mockRejectedValueOnce(fail);
        }
        Object.assign(values.parser, { project: parse });
      }
      await controller.openProject(line('B'));
      expect(old.signal.aborted).toBe(true);
      expect(source.closeSourceSession.mock.calls.map(([s]) => s.id)).toEqual(['A', 'B']);
      expect(controller.pluginProject).toBeNull();
      expect(values.currentProjectId()).toBeUndefined();
      expect(notify).toHaveBeenCalledWith(expect.stringContaining(fail.message));
    },
  );

  it('does not publish a pending line, or close the new import when an old read rejects', async () => {
    const { controller, values, tokens, line } = lines();
    await controller.openProject(line('A'));
    let reject!: (error: Error) => void;
    bridge.loadCache.mockReturnValueOnce(
      new Promise((_, no) => {
        reject = no;
      }),
    );
    const pending = controller.openProject(line('B'));
    await vi.waitFor(() => expect(bridge.loadCache).toHaveBeenCalledWith('B'));
    expect(controller.pluginProject).toBeNull();
    tokens.beginImport();
    await controller.cancelOpening();
    await controller.openStored(line('C'), tokens.beginImport(), {
      cache: line('C'),
      save: vi.fn(),
    });
    reject(Error('late B'));
    await pending;
    expect(values.currentProjectId()).toBe('C');
    expect(controller.pluginProject?.project.projectId).toBe('C');
    expect(source.closeSourceSession.mock.calls.map(([s]) => s.id)).toEqual(['A', 'B']);
  });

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

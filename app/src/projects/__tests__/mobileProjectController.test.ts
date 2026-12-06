import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MobileSessionTokens } from '../../app/mobileSessionTokens';
import type { MobileProjectHost } from '../mobileProjectController';
import { MobileProjectController } from '../mobileProjectController';

const bridge = vi.hoisted(() => ({
  listProjects: vi.fn(),
  native: false,
}));
vi.mock('../../native/bridge', () => bridge);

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
  bridge.native = false;
});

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
});

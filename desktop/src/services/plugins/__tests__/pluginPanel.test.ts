// @vitest-environment node
import { expect, it, vi } from 'vitest';
import { DatasetHost } from '@gim/plugin-api';
import { createDesktopPluginPanelAdapter } from '../pluginPanel.js';

const invoke = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/api/core', () => ({ invoke }));

const row = {
  installationId: 'local',
  enabled: true,
  configRevision: 1,
  storedSecrets: [],
  values: {},
  manifest: {
    id: 'notes',
    name: 'Notes',
    version: '1',
    publisher: 'Local',
    hostApi: 1,
    entry: 'plugin.js',
    assets: [],
    domains: [],
    capabilities: ['test-connection'],
    settings: [],
    datasets: [],
  },
};
function panel() {
  invoke.mockReset();
  const datasets = new DatasetHost();
  const register = vi.spyOn(datasets, 'register');
  const adapter = createDesktopPluginPanelAdapter(() => null, datasets);
  return { adapter, datasets, register };
}

it('reuses a registration and revokes availability or disabled connections before invoking the host', async () => {
  const { adapter, register } = panel();
  invoke.mockResolvedValue([row]);
  await adapter.read();
  await adapter.read();
  expect(register).toHaveBeenCalledOnce();
  invoke.mockResolvedValueOnce([{ ...row, runtimeUnavailableReason: 'unavailable' }]);
  await adapter.read();
  await expect(adapter.testConnection('local')).rejects.toThrow('unavailable');
  invoke.mockResolvedValueOnce([{ ...row, enabled: false }]);
  await adapter.read();
  await expect(adapter.testConnection('local')).rejects.toThrow('插件未启用');
  expect(register).toHaveBeenCalledTimes(3);
  expect(invoke).toHaveBeenCalledTimes(4);
});

it('does not let the latest refresh retain an installation being removed', async () => {
  const { adapter, datasets, register } = panel();
  invoke.mockResolvedValue([row]);
  await adapter.read();
  let release!: () => void;
  const wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  const uninstall = datasets.uninstall.bind(datasets);
  vi.spyOn(datasets, 'uninstall').mockImplementationOnce(async (id) => {
    await wait;
    await uninstall(id);
  });
  invoke.mockResolvedValueOnce([]);
  const stale = adapter.read();
  await vi.waitFor(() => expect(datasets.uninstall).toHaveBeenCalledOnce());
  const current = adapter.read();
  await Promise.resolve();
  release();
  await expect(stale).rejects.toThrow('插件列表已刷新');
  await current;
  expect(register).toHaveBeenCalledTimes(2);
});

it('cancels preparation when the panel is disposed and never starts stale execution', async () => {
  const { adapter } = panel();
  invoke.mockResolvedValueOnce([row]);
  await adapter.read();
  let prepare!: (value: { requestId: number }) => void;
  invoke.mockReturnValueOnce(
    new Promise((resolve) => {
      prepare = resolve;
    }),
  );
  const connection = adapter.testConnection('local');
  adapter.dispose();
  prepare({ requestId: 17 });
  await expect(connection).rejects.toThrow();
  const actions = invoke.mock.calls.map((call) => call[1].request.action);
  expect(actions).toEqual(['list', 'prepare', 'cancel']);
});

import { describe, expect, it, vi } from 'vitest';
import { DatasetHost } from '../runtime';
import { DatasetQueryError, type DatasetRow, type PluginDatasetRuntime } from '../dataset';

const manifest = {
  hostApi: 1,
  id: 'sample',
  name: 'Sample',
  version: '1',
  publisher: 'Example',
  entry: 'main.js',
  assets: [],
  capabilities: [],
  domains: [],
  settings: [],
  datasets: [
    {
      id: 'entries',
      label: 'Entries',
      inputs: [{ key: 'day', label: 'Day', type: 'date' }],
      columns: [{ key: 'count', label: 'Count', type: 'number' }],
      details: [{ key: 'note', label: 'Note', type: 'text' }],
    },
  ],
};
const context = {
  project: {
    projectId: 'project-1',
    sourceSha256: 'a'.repeat(64),
    projectType: 'transmission_line' as const,
    name: 'Sample line',
    externalProperties: {},
  },
  sessionGeneration: 1,
  configRevision: 1,
};
const inputs = { day: '2028-02-29' };
const rows = [{ key: 'one', values: { count: 0, note: 'Shared record' } }];

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

function setup(
  query: PluginDatasetRuntime['query'],
  dispose: PluginDatasetRuntime['dispose'] = vi.fn(),
) {
  const host = new DatasetHost();
  const factory = vi.fn(() => ({ query, dispose }));
  host.register(manifest, factory, 'installation-1');
  host.setContext(context);
  return { host, factory };
}

describe('explicit plugin datasets', () => {
  it('registers disabled, never fetches when opening a project and freezes a detached snapshot', async () => {
    const cells = { count: 0, note: 'Shared record' };
    const query = vi.fn(async () => [{ key: 'one', values: cells }]);
    const { host, factory } = setup(query);
    expect(factory).not.toHaveBeenCalled();
    await expect(host.query('sample', 'entries', inputs)).rejects.toThrow('unavailable');
    host.enable('sample');
    host.enable('sample');
    expect(factory).toHaveBeenCalledTimes(1);
    expect(query).not.toHaveBeenCalled();
    const result = await host.query('sample', 'entries', inputs);
    expect(result).toMatchObject({
      pluginId: 'sample',
      installationId: 'installation-1',
      context,
      inputs,
      rows,
    });
    cells.count = 9;
    expect(host.snapshot?.rows[0].values.count).toBe(0);
    expect(Object.isFrozen(result?.rows[0].values)).toBe(true);
    host.setContext({ ...context });
    expect(host.snapshot).toBe(result);
    host.setContext({ ...context, configRevision: 2 });
    expect(host.snapshot).toBeUndefined();
  });

  it('insists on declared datasets, own calendar inputs and a current project', async () => {
    const { host } = setup(async () => []);
    host.enable('sample');
    await expect(host.query('sample', 'other', inputs)).rejects.toThrow('unavailable');
    for (const invalid of [
      { day: '2027-02-29' },
      { day: '2028-04-31' },
      { day: 'not-a-date' },
      { ...inputs, extra: 'x' },
    ]) {
      await expect(host.query('sample', 'entries', invalid)).rejects.toThrow();
    }
    await expect(
      host.query('sample', 'entries', Object.assign(Object.create(inputs), { unknown: 'x' })),
    ).rejects.toThrow();
    expect((await host.query('sample', 'entries', inputs))?.rows).toEqual([]);
    host.setContext(null);
    await expect(host.query('sample', 'entries', inputs)).rejects.toThrow('unavailable');
    expect(host.snapshot).toBeUndefined();
  });

  it.each(['cancel', 'session', 'project', 'settings', 'disable', 'uninstall'] as const)(
    'drops stale progress and settles immediately for %s even if the transport ignores abort',
    async (action) => {
      const work = deferred<readonly DatasetRow[]>();
      let report!: (count: number) => void;
      let signal!: AbortSignal;
      const progress = vi.fn();
      const { host } = setup((_request, abortSignal, publish) => {
        signal = abortSignal;
        report = publish;
        return work.promise;
      });
      host.enable('sample');
      const pending = host.query('sample', 'entries', inputs, progress);
      report(1);
      report(1);
      report(0);
      switch (action) {
        case 'cancel':
          host.cancel();
          break;
        case 'session':
          host.setContext({ ...context, sessionGeneration: 2 });
          break;
        case 'project':
          host.setContext({
            ...context,
            project: {
              ...context.project,
              projectId: 'project-2',
              sourceSha256: 'b'.repeat(64),
              projectType: 'substation',
            },
          });
          break;
        case 'settings':
          host.setContext({ ...context, configRevision: 2 });
          break;
        case 'disable':
          await host.disable('sample');
          break;
        case 'uninstall':
          await host.uninstall('sample');
          break;
      }
      expect(signal.aborted).toBe(true);
      expect(await pending).toBeUndefined();
      report(2);
      work.resolve(rows);
      expect(progress.mock.calls).toEqual([[1]]);
      expect(host.snapshot).toBeUndefined();
    },
  );

  it('keeps a newer result when a prior request later fails', async () => {
    const old = deferred<readonly DatasetRow[]>();
    let calls = 0;
    const { host } = setup(() => (++calls === 1 ? old.promise : Promise.resolve(rows)));
    host.enable('sample');
    const prior = host.query('sample', 'entries', inputs);
    const current = await host.query('sample', 'entries', {
      day: '2028-03-01',
    });
    old.reject(new Error('late'));
    expect(await prior).toBeUndefined();
    expect(host.snapshot).toBe(current);
    expect(current?.inputs.day).toBe('2028-03-01');
  });

  it('rejects duplicate row IDs, undeclared or wrong-typed cells and nonfinite numbers atomically', async () => {
    const invalidRows = [
      [...rows, ...rows],
      [{ key: 'one', values: { hidden: 'private' } }],
      [{ key: 'one', values: { count: '3' } }],
      [{ key: 'one', values: { count: Infinity } }],
    ];
    for (const bad of invalidRows) {
      const { host } = setup(async () => bad as readonly DatasetRow[]);
      host.enable('sample');
      await expect(host.query('sample', 'entries', inputs)).rejects.toMatchObject({
        code: 'failed',
      });
      expect(host.snapshot).toBeUndefined();
    }
  });

  it('revokes and serializes disposal, then permits a fresh installation', async () => {
    const release = deferred<void>();
    const dispose = vi.fn(() => release.promise);
    const { host } = setup(async () => rows, dispose);
    host.enable('sample');
    await host.query('sample', 'entries', inputs);
    const stopping = host.disable('sample');
    const removing = host.uninstall('sample');
    expect(host.snapshot).toBeUndefined();
    expect(() => host.enable('sample')).toThrow('stopping');
    await expect(host.query('sample', 'entries', inputs)).rejects.toThrow('unavailable');
    release.resolve();
    await Promise.all([stopping, removing]);
    expect(dispose).toHaveBeenCalledTimes(1);
    expect(() => host.enable('sample')).toThrow('not installed');
    host.register(manifest, () => ({ query: async () => rows, dispose() {} }), 'installation-2');
    host.enable('sample');
    expect((await host.query('sample', 'entries', inputs))?.installationId).toBe('installation-2');
  });

  it('preserves bounded failure categories without forwarding adapter messages', async () => {
    const classified = new DatasetQueryError('permission');
    classified.message = 'sensitive adapter diagnostics';
    const { host } = setup(async () => {
      throw classified;
    });
    host.enable('sample');
    await expect(host.query('sample', 'entries', inputs)).rejects.toMatchObject({
      code: 'permission',
      message: 'permission',
    });
    expect(host.snapshot).toBeUndefined();
  });

  it('keeps a failed teardown revoked until cleanup is retried', async () => {
    const dispose = vi
      .fn()
      .mockRejectedValueOnce(new Error('teardown failed'))
      .mockResolvedValue(undefined);
    const { host } = setup(async () => rows, dispose);
    host.enable('sample');
    await expect(host.uninstall('sample')).rejects.toThrow('teardown failed');
    expect(() => host.enable('sample')).toThrow('stopping');
    await expect(host.query('sample', 'entries', inputs)).rejects.toThrow('unavailable');
    await host.uninstall('sample');
    expect(dispose).toHaveBeenCalledTimes(2);
    expect(() => host.enable('sample')).toThrow('not installed');
  });

  it('isolates registration and disposal from other installed providers', async () => {
    const { host, factory } = setup(async () => rows);
    expect(() => host.register(manifest, factory, 'installation-2')).toThrow('duplicate');
    expect(() => host.register({ ...manifest, id: 'other' }, factory, 'installation-1')).toThrow(
      'duplicate',
    );
    host.register({ ...manifest, id: 'other' }, factory, 'installation-2');
    host.enable('other');
    host.enable('sample');
    const sample = await host.query('sample', 'entries', inputs);
    await host.uninstall('other');
    expect(host.snapshot).toBe(sample);
  });
});

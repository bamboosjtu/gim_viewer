import { spawnSync } from 'node:child_process';
export function systemCapabilities() {
  if (process.platform !== 'win32')
    return { availability: 'unsupported', reason: 'windows-required' };
  const probe = (arg) =>
    spawnSync('wpr.exe', [arg], { windowsHide: true, encoding: 'utf8', timeout: 5000 });
  const sources = probe('-pmcsources'),
    profiles = probe('-profiles');
  const exporter = spawnSync('where.exe', ['WPAExporter.exe'], {
    windowsHide: true,
    encoding: 'utf8',
    timeout: 2000,
  });
  return {
    availability: profiles.status === 0 ? 'available' : 'unavailable',
    wpr: profiles.status === 0,
    wpaExporter: exporter.status === 0 ? exporter.stdout.trim().split(/\r?\n/)[0] : null,
    pmcSources:
      sources.status === 0
        ? sources.stdout
            .split(/\r?\n/)
            .map((s) => s.match(/^\s*\d+\s+(\w+)\s+/)?.[1])
            .filter(Boolean)
        : [],
    permission: 'authenticated-system-helper-required',
    elevatedCaptureAvailable: false,
    actualCaptureVerified: false,
  };
}
export class SystemCapture {
  constructor(config) {
    this.config = config;
  }
  async start() {
    const c = this.config;
    if (
      !Number.isFinite(c.durationMs) ||
      c.durationMs < 1 ||
      c.durationMs > 30000 ||
      !Number.isSafeInteger(c.bufferMiB) ||
      c.bufferMiB < 8 ||
      c.bufferMiB > 256
    )
      throw Error('system-window-and-buffer-budget-required');
    // A writable JSON plan cannot authorize privileged filesystem or WPR work.
    // Keep independent CPU/GPU diagnostics usable while no authenticated,
    // protected system collector is installed. Never launch a legacy fallback.
    this.result = {
      status: 'unavailable',
      reason: 'authenticated-system-helper-required',
      requestedAtMs: performance.now(),
      actualCaptureVerified: false,
    };
  }
  async stop() {
    return { ...this.result, endedAtMs: performance.now() };
  }
}

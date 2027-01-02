import { afterEach, it, expect, vi } from 'vitest';
import { logger, debugLog, debugWarn } from '../logger.js';
import { reportBackgroundError } from '../backgroundErrors.js';

afterEach(() => {
  vi.restoreAllMocks();
});

it('gates debug messages and preserves structured context and error identity', () => {
  const log = vi.spyOn(console, 'log').mockImplementation(() => {});
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const error = vi.spyOn(console, 'error').mockImplementation(() => {});
  const failure = Object.assign(Error('same display message'), { code: 'SOURCE_CHANGED' });
  debugLog(false, 'ignored');
  debugWarn(false, 'ignored');
  debugLog(true, 'enabled');
  debugWarn(true, 'context', { project: 1 });
  logger.error('open', failure);
  expect(log.mock.calls).toEqual([['enabled']]);
  expect(warn.mock.calls).toEqual([['context', { project: 1 }]]);
  expect(error.mock.calls).toEqual([['open', failure]]);
  expect(error.mock.calls[0][1]).toBe(failure);
});

it('reports a native failure unchanged and ignores cancellation', () => {
  const sink = vi.spyOn(logger, 'error').mockImplementation(() => {});
  const error = {
    code: 'SOURCE_CHANGED',
    message: 'source changed',
    context: { operation: 'restore' },
  };
  reportBackgroundError(error);
  reportBackgroundError(new DOMException('cancelled', 'AbortError'));
  expect(sink.mock.calls).toEqual([['[Background task]', error]]);
  expect(sink.mock.calls[0][1]).toBe(error);
});

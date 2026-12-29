import { afterEach, expect, it, vi } from 'vitest';
import { ProjectSessionState } from '../../app/session/projectSessionState.js';
import { matrixPolicy } from '../matrixPolicy.js';

afterEach(() => {
  vi.unstubAllGlobals();
});

it('always detects the layout on open, ignoring file and global preferences', () => {
  const getItem = vi.fn(() => 'a3-21-example');
  vi.stubGlobal('localStorage', { getItem });
  const state = new ProjectSessionState(() => {});
  const current = state.activate(1, 'one');
  expect(matrixPolicy(current)).toEqual({ mode: 'auto' });
  expect(matrixPolicy(current, { catalog: { matrixLayout: 'a3-21-example' } })).toEqual({
    mode: 'auto',
    inherited: 'a3-21-example',
  });
  expect(matrixPolicy(state.activate(2, 'two'))).toEqual({ mode: 'auto' });
  expect(state.isCurrent(current)).toBe(false);
  expect(getItem).not.toHaveBeenCalled();
});

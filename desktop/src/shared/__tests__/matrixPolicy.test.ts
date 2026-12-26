import { afterEach, expect, it, vi } from 'vitest';
import { ProjectSessionState } from '../../app/session/projectSessionState.js';
import { savedMatrixMode, saveMatrixMode } from '../matrixPolicy.js';

afterEach(() => {
  vi.unstubAllGlobals();
});
it('freezes a file override on activation and defaults other files to automatic', () => {
  const values = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => values.get(k) ?? null,
    setItem: (k: string, v: string) => values.set(k, v),
  });
  const state = new ProjectSessionState(() => {});
  expect(savedMatrixMode('one')).toBe('auto');
  saveMatrixMode('one', 'a3-21-example');
  const current = state.activate(1, 'one');
  expect(current.matrixMode).toBe('a3-21-example');
  saveMatrixMode('one', 'project-column-major');
  expect(state.capture().matrixMode).toBe('a3-21-example');
  expect(state.activate(1, 'one').matrixMode).toBe('project-column-major');
  expect(state.isCurrent(current)).toBe(false);
  expect(state.activate(2, 'two').matrixMode ?? 'auto').toBe('auto');
  saveMatrixMode(null, 'a3-21-example');
  expect(savedMatrixMode('two')).toBe('a3-21-example');
  saveMatrixMode('two', 'auto');
  expect(savedMatrixMode('two')).toBe('auto');
});
it('uses sample priority if browser settings cannot be read', () => {
  vi.stubGlobal('localStorage', {
    getItem: () => {
      throw new Error('blocked');
    },
  });
  expect(savedMatrixMode('source')).toBe('auto');
});

/**
 * 线路底图模式持久化单测。
 */

import { expect, it } from 'vitest';
import { setTiandituKey } from '../tianditu.js';
import {
  runtimeBasemapMode, setRuntimeBasemapMode, resetRuntimeBasemapMode,
} from '../features.js';

it('persists the user-selected basemap across line project reopen', () => {
  localStorage.removeItem('gim-line-basemap-mode');
  resetRuntimeBasemapMode();
  expect(runtimeBasemapMode).toBe('osm-online');
  setTiandituKey('test-only');
  setRuntimeBasemapMode('tianditu-vector');
  expect(runtimeBasemapMode).toBe('tianditu-vector');
  resetRuntimeBasemapMode();
  expect(runtimeBasemapMode).toBe('tianditu-vector');
  setTiandituKey('');
  resetRuntimeBasemapMode();
  expect(runtimeBasemapMode).toBe('osm-online');
  localStorage.removeItem('gim-line-basemap-mode');
});

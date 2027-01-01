import { afterEach, expect, it, vi } from 'vitest';
import { openSettingsPanel } from '../settingsPanel.js';
import { savedStationColorMode } from '@gim/gim-primitives/geometry/stationPalette.js';

vi.mock('../../services/project/appSettings.js', () => ({
  SETTING_TIANDITU_KEY: 'key',
  SETTING_SKIP_LARGE_IFC: 'skip',
  getSetting: () => '',
  isSettingEnabled: () => false,
  updateSetting: async () => {},
}));
afterEach(() => {
  document.querySelector<HTMLElement>('#settings-close')?.click();
  localStorage.removeItem('gim-station-color-mode');
  localStorage.removeItem('gim-station-fine');
});
it('defaults to standard, cancels an edit and persists original on save', async () => {
  openSettingsPanel();
  expect(document.querySelector('#settings-matrix-mode')).toBeNull();
  expect(document.querySelector('#settings-modal')?.textContent).not.toContain('矩阵排列');
  const select = () => document.querySelector<HTMLSelectElement>('#settings-station-colors')!;
  expect(select().value).toBe('standard');
  select().value = 'original';
  document.querySelector<HTMLElement>('#settings-cancel')!.click();
  expect(savedStationColorMode()).toBe('standard');
  openSettingsPanel();
  select().value = 'original';
  const quality = document.querySelector<HTMLSelectElement>('#settings-station-fine')!;
  expect(quality.value).toBe('0');
  quality.value = '1';
  document.querySelector<HTMLElement>('#settings-save')!.click();
  await vi.waitFor(() => expect(savedStationColorMode()).toBe('original'));
  expect(localStorage.getItem('gim-station-fine')).toBe('1');
});

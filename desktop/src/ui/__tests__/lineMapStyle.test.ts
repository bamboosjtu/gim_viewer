import { afterEach, expect, it, vi } from 'vitest';
import { setTiandituKey } from '../../config/tianditu.js';
import {
  createOsmOnlineRasterStyle,
  createTiandituSatelliteStyle,
  osmBackup,
} from '../lineMapStyle.js';

afterEach(() => setTiandituKey(''));

it('uses the standard OSM host without a token or a second tile provider', () => {
  const { sources } = createOsmOnlineRasterStyle();
  expect(Object.keys(sources)).toEqual(['osm']);
  expect(sources.osm).toMatchObject({
    tiles: ['https://tile.openstreetmap.org/{z}/{x}/{y}.png'],
    maxzoom: 19,
    attribution: '© OpenStreetMap contributors',
  });
});

it('does not create a Tianditu layer until a key is configured', () => {
  setTiandituKey('');
  expect(createTiandituSatelliteStyle).toThrow(/Key/);
  setTiandituKey('demo');
  expect(JSON.stringify(createTiandituSatelliteStyle())).toContain('tk=demo');
});

it('keeps the backup dormant until needed and only inserts it once under OSM', () => {
  const map = { getLayer: vi.fn(), getSource: vi.fn(), addSource: vi.fn(), addLayer: vi.fn() };
  const activate = osmBackup(map);
  activate();
  expect(map.addSource).not.toHaveBeenCalled();
  map.getLayer.mockReturnValue({ id: 'osm-raster' });
  activate();
  activate();
  expect(map.addSource).toHaveBeenCalledOnce();
  expect(map.addLayer).toHaveBeenCalledWith(
    expect.objectContaining({ source: 'osm-fallback' }),
    'osm-raster',
  );
});

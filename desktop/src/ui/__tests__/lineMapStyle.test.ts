import { afterEach, expect, it } from 'vitest';
import { setTiandituKey } from '../../config/tianditu.js';
import { createOsmOnlineRasterStyle, createTiandituSatelliteStyle } from '../lineMapStyle.js';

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

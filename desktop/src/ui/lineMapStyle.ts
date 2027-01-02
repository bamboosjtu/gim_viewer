/** OSM 直接请求标准瓦片。天地图在用户配置密钥后按底图与注记两层加载。 */
import type { Map as MapLibreMap, StyleSpecification } from 'maplibre-gl';
import {
  buildTiandituTileUrl,
  TIANDITU_ATTRIBUTION,
  isTiandituKeyAvailable,
  TIANDITU_SUBDOMAINS,
  type TiandituLayerType,
} from '../config/tianditu.js';

/** 空白 style：仅一个 background 层，不引入任何 source / 瓦片 */
export function createEmptyLineMapStyle(): StyleSpecification {
  return {
    version: 8,
    sources: {},
    layers: [
      {
        id: 'background',
        type: 'background',
        paint: {
          'background-color': '#f8fafc',
        },
      },
    ],
  };
}

/**
 * OpenStreetMap 在线 raster style。
 *
 * - 使用官方 tile.openstreetmap.org（HTTPS），不使用 a/b/c 子域
 * - tileSize: 256（OSM 标准）
 * - attribution 必须显示（ODbL 许可要求）
 *
 * 限制（M4-A2 第 3 轮 spec）：
 * - 不批量下载瓦片
 * - 不预取大范围瓦片
 * - 不缓存为离线包
 * - 不做 GCJ-02 坐标偏移
 */
export function createOsmOnlineRasterStyle(): StyleSpecification {
  return {
    version: 8,
    sources: {
      osm: {
        type: 'raster',
        tiles: ['https://tile.openstreetmap.org/{z}/{x}/{y}.png'],
        tileSize: 256,
        maxzoom: 19,
        attribution: '© OpenStreetMap contributors',
      },
    },
    layers: [
      {
        id: 'background',
        type: 'background',
        paint: { 'background-color': '#e6eaee' },
      },
      {
        id: 'osm-raster',
        type: 'raster',
        source: 'osm',
      },
    ],
  };
}

/**
 * 天地图卫星影像 style：img_w 底图 + cia_w 注记双图层。
 *
 * - img_w：卫星影像（高分辨率遥感影像）
 * - cia_w：影像注记（中文地名/道路名标签，叠加在影像之上）
 * - 双 source 叠加：底图层在下，注记层在上
 * - 子域 t0~t4 轮询以突破浏览器单域名 6 连接限制
 * - attribution 必须显示（天地图许可要求）
 *
 * @throws 当天地图 API Key 未配置时抛错（由调用方预防）
 */
export function createTiandituSatelliteStyle(): StyleSpecification {
  if (!isTiandituKeyAvailable()) {
    throw new Error('天地图 API Key 未配置，请在“更多 → 设置”中填写');
  }
  return {
    version: 8,
    sources: {
      'tianditu-img': {
        type: 'raster',
        tiles: tiandituTiles('img_w'),
        tileSize: 256,
        attribution: TIANDITU_ATTRIBUTION,
      },
      'tianditu-cia': {
        type: 'raster',
        tiles: tiandituTiles('cia_w'),
        tileSize: 256,
      },
    },
    layers: [
      {
        id: 'background',
        type: 'background',
        paint: { 'background-color': '#e6eaee' },
      },
      {
        id: 'tianditu-img-raster',
        type: 'raster',
        source: 'tianditu-img',
      },
      {
        id: 'tianditu-cia-raster',
        type: 'raster',
        source: 'tianditu-cia',
      },
    ],
  };
}

/**
 * 天地图地形图 style：ter_w 底图 + cta_w 注记双图层。
 *
 * - ter_w：地形渲染图（DEM 着色，呈现山脉/河谷）
 * - cta_w：地形注记（地名/等高线标签）
 * - 双 source 叠加：底图层在下，注记层在上
 * - 子域 t0~t4 轮询以突破浏览器单域名 6 连接限制
 * - attribution 必须显示（天地图许可要求）
 *
 * @throws 当天地图 API Key 未配置时抛错（由调用方预防）
 */
export function createTiandituTerrainStyle(): StyleSpecification {
  if (!isTiandituKeyAvailable()) {
    throw new Error('天地图 API Key 未配置，请在“更多 → 设置”中填写');
  }
  return {
    version: 8,
    sources: {
      'tianditu-ter': {
        type: 'raster',
        tiles: tiandituTiles('ter_w'),
        tileSize: 256,
        attribution: TIANDITU_ATTRIBUTION,
      },
      'tianditu-cta': {
        type: 'raster',
        tiles: tiandituTiles('cta_w'),
        tileSize: 256,
      },
    },
    layers: [
      {
        id: 'background',
        type: 'background',
        paint: { 'background-color': '#e6eaee' },
      },
      {
        id: 'tianditu-ter-raster',
        type: 'raster',
        source: 'tianditu-ter',
      },
      {
        id: 'tianditu-cta-raster',
        type: 'raster',
        source: 'tianditu-cta',
      },
    ],
  };
}

/**
 * 天地图矢量图 style：vec_w 底图 + cva_w 注记双图层。
 *
 * - vec_w：矢量底图（道路/行政区/水系）
 * - cva_w：矢量注记（中文地名/道路名标签）
 * - 双 source 叠加：底图层在下，注记层在上
 * - 子域 t0~t4 轮询
 * - attribution 必须显示
 *
 * @throws 当天地图 API Key 未配置时抛错（由调用方预防）
 */
export function createTiandituVectorStyle(): StyleSpecification {
  if (!isTiandituKeyAvailable()) {
    throw new Error('天地图 API Key 未配置，请在“更多 → 设置”中填写');
  }
  return {
    version: 8,
    sources: {
      'tianditu-vec': {
        type: 'raster',
        tiles: tiandituTiles('vec_w'),
        tileSize: 256,
        attribution: TIANDITU_ATTRIBUTION,
      },
      'tianditu-cva': {
        type: 'raster',
        tiles: tiandituTiles('cva_w'),
        tileSize: 256,
      },
    },
    layers: [
      {
        id: 'background',
        type: 'background',
        paint: { 'background-color': '#e6eaee' },
      },
      {
        id: 'tianditu-vec-raster',
        type: 'raster',
        source: 'tianditu-vec',
      },
      {
        id: 'tianditu-cva-raster',
        type: 'raster',
        source: 'tianditu-cva',
      },
    ],
  };
}

/** 天地图 tiles 数组：全部子域参与负载均衡，提升瓦片并行加载速度 */
function tiandituTiles(layer: TiandituLayerType): string[] {
  return TIANDITU_SUBDOMAINS.map((sub) => buildTiandituTileUrl(layer, sub));
}

/** Insert a backup only after the standard OSM source fails or stalls. */
export function osmBackup(
  map: Pick<MapLibreMap, 'getLayer' | 'getSource' | 'addSource' | 'addLayer'>,
) {
  let active = false;
  return () => {
    if (active || !map.getLayer('osm-raster')) return;
    active = true;
    try {
      if (!map.getSource('osm-fallback')) {
        map.addSource('osm-fallback', {
          type: 'raster',
          tiles: ['https://basemaps.cartocdn.com/light_all/{z}/{x}/{y}.png'],
          tileSize: 256,
          maxzoom: 19,
          attribution: '© OpenStreetMap contributors © CARTO',
        });
      }
      map.addLayer(
        { id: 'osm-fallback-raster', type: 'raster', source: 'osm-fallback' },
        'osm-raster',
      );
    } catch {
      // A disposed or incomplete style must not interrupt the engineering overlay.
      active = false;
    }
  };
}

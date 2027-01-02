import { lineSwitch } from '@gim/powerline-viewer/switch';
import { geographicPaths } from '@gim/powerline-core/linePaths.js';
import type {
  LineRenderOptions,
  LineProjectViewHandle,
  LineMapEventTarget,
} from '../features/powerline/presentation/linePresentationPort.js';
import type { LineProjectProjection } from '../features/powerline/presentation/lineProjectProjection.js';
import { renderBasemapControls, isTiandituMode } from './lineBasemapControls.js';
import {
  renderLineRawProperties,
  renderLineAttributeRecords,
  renderLineRelationGroups,
  relationSection,
  renderLineSourceRefs,
  buildLineNodeBuckets,
  nodeDisplayName,
  pathMatchesReference,
  formatNumber,
  renderLineModSources,
} from '../features/powerline/presentation/lineInspectorProjection.js';
import { reportBackgroundError } from '../utils/backgroundErrors.js';
/**
 * 线路工程 UI 渲染层。
 *
 * 复用左侧层级树面板（cbmTreePanel）显示线路 CBM 树，
 * 复用文件设备面板（fileDevPanel）显示文件摘要，
 * 复用属性面板（propsDrawerBody）显示节点属性。
 *
 * 关键约束（spec 五）：
 * - 点击线路节点只展示属性，不创建 ViewerRuntime
 * - 不弹 IFC 模态框
 * - 不显示"未找到 IFC 文件"为错误
 */

import type { AppState } from '../app/state.js';
import type { GimGraph, GimGraphNode } from '@gim/powerline-core/gimGraphTypes.js';
import { type LineMapData, type WireSegment } from '../gim/lineMapData.js';
import { escapeHtml } from '../shared/html.js';
import {
  cbmTreePanel,
  fileDevPanel,
  modelListEl,
  propsDrawerBody,
  propsDrawer,
  emptyTipEl,
  container,
} from './dom.js';
import { showModelTabOnly } from './tabs.js';
import type { LineMapRenderPhase, LineMapViewHandle } from './lineMapView.js';
import type { LineMapBaseLayerHandle } from './lineMapBaseLayer.js';
import type { LineMapProjection, GeoBBox } from './lineMapProjection.js';
import { createMapLibreProjection } from './lineMapProjection.js';
import { renderLineMap } from './lineMapView.js';
import {
  buildLineAttributeIndex,
  lineBundleSpacing,
} from '../features/powerline/presentation/lineAttributeIndex.js';
import { buildWireSemanticInfo } from '../features/powerline/presentation/lineWireSemanticService.js';
import type { WireSemanticInfo } from '../features/powerline/presentation/lineWireSemanticService.js';
import type { LineCatenaryAuditExportPayload } from '../features/powerline/diagnostics/lineCatenaryAuditExportService.js';
import { DEBUG_LINE_MAP } from '../config/debug.js';
import {
  ENABLE_CATENARY,
  runtimeBasemapMode,
  setRuntimeBasemapMode,
  resetRuntimeBasemapMode,
} from '../config/features.js';
import type { LineBasemapMode } from '../config/features.js';
import { isTiandituKeyAvailable } from '../config/tianditu.js';
import {
  setBasemapStatus,
  resetBasemapStatus,
} from '../services/presentation/basemapStatusService.js';
import type { BasemapStatus } from '../services/presentation/basemapStatusService.js';
import { debugLog, logger } from '../utils/logger.js';
import { renderSearchBox } from './searchBox.js';
import { setStatusRight } from './shell/statusBar.js';
import { resolveLineNavigationTarget } from '../features/powerline/presentation/lineNavigationTargets.js';
import type {
  LineNavigationIndex,
  LineNavigationNode,
} from '../features/powerline/presentation/lineNavigationProjection.js';
import {
  renderLineNavigationTree,
  revealLineNavigationTarget,
  selectNavigationRow,
} from './lineNavigationTreeView.js';
import type { LineNavigationTreeHandle } from './lineNavigationTreeView.js';
import {
  renderPropertySection,
  type PropertyComponent,
  type PropertyReferenceDetail,
} from './propertyDictionary.js';
import { renderInspectorTabs } from './propsDrawer.js';
import {
  loadLineModSourcesForNode,
  type LineModRuntimeEntry,
} from '../features/powerline/presentation/lineModSourcePort.js';

import { perfBegin, perfCurrentSession } from '../utils/perfTimings.js';

/**
 * 把 LineBasemapMode 映射为成功后的 BasemapStatus。
 *
 * 用于在 MapLibre overlay 初始化成功后上报状态。
 */
function basemapStatusFromMode(mode: LineBasemapMode): BasemapStatus {
  switch (mode) {
    case 'osm-online':
      return 'osm-online';
    case 'tianditu-satellite':
      return 'tianditu-satellite';
    case 'tianditu-terrain':
      return 'tianditu-terrain';
    case 'tianditu-vector':
      return 'tianditu-vector';
    default:
      return 'empty';
  }
}

class LineViewResources {
  scene?: ReturnType<typeof lineSwitch>;
  inspectorGeneration = 0;
  mapGeneration = 0;
  disposed = false;
  closeLineModel: (() => void) | undefined;
  currentLineState: AppState | null = null;
  currentLineInspectorNode: GimGraphNode | null = null;
  currentLineInspectorSourcePaths = new Set<string>();
  mapCreationController: AbortController | null = null;
  lineMapHandle: LineMapViewHandle | null = null;
  lineNavigationHandle: LineNavigationTreeHandle | null = null;
  lineSearchHandle: ReturnType<typeof renderSearchBox> | null = null;
  lineMapData: LineMapData | null = null;
  lineNavigationIndex: LineNavigationIndex | null = null;
  currentLineCatenaryEnabled = ENABLE_CATENARY;
  latestCatenaryAuditPayload: LineCatenaryAuditExportPayload | null = null;
  latestCatenaryAuditContext: { graph: GimGraph; mapData: LineMapData } | null = null;
  maplibreProbeHandle: LineMapBaseLayerHandle | null = null;
  mapFrameObserver: ((map: LineMapEventTarget) => void) | undefined;
  maplibreInteractionCleanup: Array<() => void> = [];
  currentShowMessage: ((text: string) => void) | null = null;
  basemapLayerContext: { layerPanel: HTMLElement; mapData: LineMapData } | null = null;
  removeBasemapSettingsListener: (() => void) | null = null;
}
const projectViews = new WeakMap<AppState, LineViewResources>();

function renderLineFileSummary(graph: GimGraph): void {
  fileDevPanel.innerHTML = '';
  const stats = graph.stats;

  // 文件计数统一从 stats 读取（与缓存恢复路径一致：
  // 缓存命中时 filesByType 数组为空，计数仅存在于 stats）
  const summary: [string, string][] = [
    ['CBM 文件', String(stats.CBM || 0)],
    ['DEV 文件', String(stats.DEV || 0)],
    ['FAM 文件', String(stats.FAM || 0)],
    ['PHM 文件', String(stats.PHM || 0)],
    ['MOD 文件', String(stats.MOD || 0)],
    ['STL 文件', String(stats.STL || 0)],
    ['IFC 文件', String(stats.IFC || 0)],
    ['—', '—'],
    ['F1System', String(stats.F1System || 0)],
    ['F2System', String(stats.F2System || 0)],
    ['F3System', String(stats.F3System || 0)],
    ['F4System', String(stats.F4System || 0)],
    ['Tower_Device', String(stats.Tower_Device || 0)],
    ['Wire_Device', String(stats.Wire_Device || 0)],
    ['WIRE', String(stats.WIRE || 0)],
    ['CROSS', String(stats.CROSS || 0)],
    ['—', '—'],
    ['节点总数', String(stats.total || 0)],
  ];

  const wrap = document.createElement('div');
  wrap.className = 'props-section';
  const title = document.createElement('div');
  title.className = 'props-section-title';
  title.textContent = '线路工程文件摘要';
  wrap.appendChild(title);
  const table = document.createElement('table');
  table.className = 'props-table';
  for (const [k, v] of summary) {
    const tr = document.createElement('tr');
    const tdK = document.createElement('td');
    tdK.className = 'prop-key';
    tdK.textContent = k;
    const tdV = document.createElement('td');
    tdV.className = 'prop-val';
    tdV.textContent = v;
    tr.appendChild(tdK);
    tr.appendChild(tdV);
    table.appendChild(tr);
  }
  wrap.appendChild(table);
  fileDevPanel.appendChild(wrap);
}

/** 渲染模型面板（线路工程无 IFC 模型，清空占位） */
function renderLineModelPanel(): void {
  if (!modelListEl) return;
  modelListEl.innerHTML = '';
}

/**
 * Phase 5：渲染地图数据统计与未解析引用摘要。
 *
 * 数据来源：mapData.stats + mapData.unresolved。
 * - 不影响原文件摘要（renderLineFileSummary）
 * - unresolved 数量较大时只显示数量，不展开全部路径
 * - CROSS 无坐标时不被当成错误，只显示"未定位跨越点数量"
 */
function renderMapStats(mapData: LineMapData): void {
  const s = mapData.stats;
  const u = mapData.unresolved;

  const rows: [string, string][] = [
    ['塔位总数', String(s.towerTotal)],
    ['有坐标塔位', String(s.towerWithBlha)],
    ['导线段总数', String(s.wireTotal)],
    ['有端点导线', String(s.wireWithEndpoints)],
    ['跨越点总数', String(s.crossTotal)],
    ['有坐标跨越点', String(s.crossWithCoord)],
    ['FAM 命中塔位', String(s.towerWithFam)],
    ['—', '—'],
    ['未定位塔位', String(u.towers.length)],
    ['未定位导线', String(u.wires.length)],
    ['未定位跨越点', String(u.crosses.length)],
    ['FAM 未命中引用', String(u.famSources.length)],
    ['DEV 未命中引用', String(u.devSources.length)],
  ];

  const wrap = document.createElement('div');
  wrap.className = 'props-section';
  const title = document.createElement('div');
  title.className = 'props-section-title';
  title.textContent = '地图数据统计';
  wrap.appendChild(title);
  const table = document.createElement('table');
  table.className = 'props-table';
  for (const [k, v] of rows) {
    const tr = document.createElement('tr');
    const tdK = document.createElement('td');
    tdK.className = 'prop-key';
    tdK.textContent = k;
    const tdV = document.createElement('td');
    tdV.className = 'prop-val';
    tdV.textContent = v;
    tr.appendChild(tdK);
    tr.appendChild(tdV);
    table.appendChild(tr);
  }
  wrap.appendChild(table);
  fileDevPanel.appendChild(wrap);
}

function attachLineModelButton(
  view: LineViewResources,
  node: GimGraphNode,
  entries: LineModRuntimeEntry[],
  state: AppState,
  generation: number,
) {
  if (
    !entries.some((e) => {
      const r = e.source?.records;
      return r && ('hNum' in r || 'H1' in r || 'OUTSIDEDIAMETER' in r);
    })
  )
    return;
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'btn btn-secondary';
  button.dataset.linePreview = '';
  button.hidden = !!view.scene?.active;
  button.textContent = '查看三维模型';
  propsDrawerBody.querySelector('.props-header')?.append(button);
  button.onclick = () => {
    void import('./lineModelDialog.js')
      .then(({ showLineModel }) => {
        if (
          view.scene?.active ||
          generation !== view.inspectorGeneration ||
          view.currentLineState !== state
        )
          return;
        view.closeLineModel?.();
        const spacing = entries.some((e) => e.source && 'OUTSIDEDIAMETER' in e.source.records)
          ? lineBundleSpacing(buildLineAttributeIndex(state), node.refs.famFiles, node.path)
          : undefined;
        view.closeLineModel = showLineModel(
          node,
          entries,
          state.captureProjectSession().sourceSha256 ?? String(state.projectGeneration),
          spacing,
        );
      })
      .catch((e) => view.currentShowMessage?.(String(e)));
  };
}
function showLineInspector(
  title: string,
  buckets: { overview: string; params: string; relations: string; source: string },
  activeTab = 'overview',
): void {
  renderInspectorTabs(`<div class="props-header">${escapeHtml(title)}</div>`, buckets, activeTab);
  propsDrawer.classList.remove('collapsed');
}

function activeInspectorTab(): string {
  return (
    propsDrawerBody.querySelector<HTMLElement>('[data-itab].active')?.getAttribute('data-itab') ||
    'overview'
  );
}

/** 当前检查器对应的业务节点及其异步解析出的来源路径。 */

/** 销毁线路地图及 MapLibre 资源。 */

function setStationCanvasVisible(visible: boolean): void {
  if (!container) return;
  for (const canvas of container.querySelectorAll<HTMLCanvasElement>('canvas')) {
    if (canvas.dataset.gimRenderer === 'three' || canvas.dataset.engine?.startsWith('three.js')) {
      canvas.style.display = visible ? 'block' : 'none';
    }
  }
}
function removeStaleLineDom(): void {
  if (!container) return;
  // A hidden/stale Three canvas must not bleed its grid through unloaded raster tiles.
  setStationCanvasVisible(false);
  // MapLibre may mount before an aborted async probe observes its generation.
  // Remove every leftover line-map layer, but never the opaque Three canvas.
  for (const element of [...container.querySelectorAll<HTMLElement>('.maplibregl-map')]) {
    element.remove();
  }
  for (const canvas of [...container.querySelectorAll<HTMLCanvasElement>('canvas')]) {
    if (canvas.dataset.gimRenderer === 'three' || canvas.dataset.engine?.startsWith('three.js'))
      continue;
    canvas.remove();
  }
}
function destroyLineMapResources(view: LineViewResources): void {
  view.mapFrameObserver = undefined;
  view.mapCreationController?.abort();
  view.mapCreationController = null;
  view.mapGeneration++;
  for (const fn of view.maplibreInteractionCleanup) {
    try {
      fn();
    } catch {
      /* ignore */
    }
  }
  view.maplibreInteractionCleanup = [];
  if (view.lineMapHandle) {
    try {
      view.lineMapHandle.destroy();
    } catch (error) {
      logger.warn('[Cleanup] line map destroy failed:', error);
    }
    view.lineMapHandle = null;
  }
  if (view.maplibreProbeHandle) {
    try {
      view.maplibreProbeHandle.destroy();
    } catch (error) {
      logger.warn('[Cleanup] MapLibre destroy failed:', error);
    }
    view.maplibreProbeHandle = null;
  }
  removeStaleLineDom();
  setStationCanvasVisible(true);
}

/** 属性面板来源按钮的线路路由：定位到可见业务树节点，不把 GUID 路径写进正文。 */
function selectLineReportSource(view: LineViewResources, sourcePath: string | undefined): boolean {
  const graph = view.currentLineState?.currentGimGraph;
  if (!sourcePath || !graph || !view.lineNavigationIndex) return false;
  const node = graph.nodesByPath.get(sourcePath);
  if (!node) return false;
  const target = resolveLineNavigationTarget(view.lineNavigationIndex, node.path);
  if (!target) return false;
  const key = revealLineNavigationTarget(view.lineNavigationIndex, target.key);
  if (key) selectTreeRow(key);
  handleLineNavigationNode(view, target);
  return true;
}
function handleLinePropertyReference(
  view: LineViewResources,
  detail: PropertyReferenceDetail,
): boolean {
  const state = view.currentLineState;
  const graph = state?.currentGimGraph;
  if (!state || state.currentProjectType !== 'transmission_line' || !graph) return false;
  let sourceNode: GimGraphNode | null = null;
  if (detail.kind === 'cbm') {
    sourceNode =
      Array.from(graph.nodesByPath.values()).find((node) =>
        pathMatchesReference(node.path, detail.path),
      ) || null;
  } else {
    const refsForKind: Record<string, (node: GimGraphNode) => string[]> = {
      dev: (node) => node.refs.devFiles,
      fam: (node) => node.refs.famFiles,
      phm: (node) => node.refs.phmFiles,
      mod: (node) => node.refs.modFiles,
      stl: (node) => node.refs.stlFiles,
      file: (node) => [...node.refs.wireFiles, ...node.refs.cbmFiles],
      ifc: (node) => node.refs.ifcFiles,
      sld: () => [],
    };
    const getRefs = refsForKind[detail.kind];
    if (getRefs) {
      sourceNode =
        Array.from(graph.nodesByPath.values()).find((node) =>
          getRefs(node).some((path) => pathMatchesReference(path, detail.path)),
        ) || null;
    }
  }
  if (!sourceNode || !view.lineNavigationIndex) {
    // MOD/PHM/STL 可能只在 DEV→PHM→几何链中出现，未作为 CBM 节点的
    // 直接 refs 持久化。它们的按钮是在当前检查器异步解析后生成的，
    // 因而可安全回到当前业务节点；仍要求路径命中当前检查器来源集合，
    // 避免旧面板按钮误跳到新节点。
    if (
      view.currentLineInspectorNode &&
      view.currentLineInspectorSourcePaths.size > 0 &&
      Array.from(view.currentLineInspectorSourcePaths).some((path) =>
        pathMatchesReference(path, detail.path),
      )
    ) {
      sourceNode = view.currentLineInspectorNode;
    }
  }
  if (!sourceNode || !view.lineNavigationIndex) {
    view.currentShowMessage?.('该来源文件未映射到可见线路节点');
    return true;
  }
  const target = resolveLineNavigationTarget(view.lineNavigationIndex, sourceNode.path);
  if (!target) {
    view.currentShowMessage?.('该来源文件未映射到可见线路节点');
    return true;
  }
  const targetKey = revealLineNavigationTarget(view.lineNavigationIndex, target.key);
  if (targetKey) selectTreeRow(targetKey);
  handleLineNavigationNode(view, target);
  return true;
}

function setInspectorSource(view: LineViewResources, node: GimGraphNode) {
  view.lineMapHandle?.setCrossPaths?.([]);
  view.currentLineInspectorNode = node;
  view.scene?.focus(node.path);
  view.currentLineInspectorSourcePaths = new Set([
    node.path,
    ...node.refs.cbmFiles,
    ...node.refs.devFiles,
    ...node.refs.famFiles,
    ...node.refs.phmFiles,
    ...node.refs.modFiles,
    ...node.refs.stlFiles,
    ...node.refs.wireFiles,
    ...node.refs.ifcFiles,
  ]);
}

/** 显示线路节点属性；MOD 解析异步补到“参数”页签，避免阻塞树交互。 */
function showLineNodeProperties(
  view: LineViewResources,
  node: GimGraphNode,
  state: AppState | null = view.currentLineState,
  displayLabel?: string,
): void {
  const generation = ++view.inspectorGeneration;
  setInspectorSource(view, node);
  const attrs = state ? buildLineAttributeIndex(state) : undefined;
  const title = displayLabel?.trim() || nodeDisplayName(node);
  showLineInspector(title, buildLineNodeBuckets(node, attrs));
  if (!state) return;
  void loadLineModSourcesForNode(state, node)
    .then((entries) => {
      if (generation !== view.inspectorGeneration || view.currentLineState !== state) return;
      for (const entry of entries) view.currentLineInspectorSourcePaths.add(entry.path);
      if (node.entityName.toUpperCase() === 'CROSS')
        view.lineMapHandle?.setCrossPaths?.(
          entries.flatMap(({ source }) =>
            source && 'pointNum' in source.records ? geographicPaths(source.records) : [],
          ),
        );
      const buckets = buildLineNodeBuckets(node, buildLineAttributeIndex(state), entries);
      showLineInspector(title, buckets, activeInspectorTab());
      attachLineModelButton(view, node, entries, state, generation);
    })
    .catch((error) => {
      if (generation !== view.inspectorGeneration || view.currentLineState !== state) return;
      const buckets = buildLineNodeBuckets(node, buildLineAttributeIndex(state), []);
      buckets.params += `<div class="props-note warning">读取线路 MOD 失败：${escapeHtml(error instanceof Error ? error.message : String(error))}</div>`;
      showLineInspector(title, buckets, activeInspectorTab());
    });
}

/** 显示地图导线属性；保持同样的四页签结构和来源按钮约定。 */
function showWireProperties(
  view: LineViewResources,
  wire: WireSegment,
  state: AppState | null = view.currentLineState,
): void {
  const info: WireSemanticInfo = buildWireSemanticInfo({ wire });
  const node = wire.nodeRef;
  setInspectorSource(view, node);
  const component: PropertyComponent = 'line-wire';
  const overview =
    renderPropertySection('导线语义', component, [
      { key: 'WIRETYPE', value: info.wireType },
      { key: 'ISJUMPER', value: info.isJumper ? '是' : '否' },
      { key: 'SPLIT', value: info.split ?? '—' },
      { key: 'KVALUE', value: info.kValue ?? '—' },
      {
        key: 'spanMeters',
        value: info.spanMeters != null ? formatNumber(info.spanMeters, 1) : '—',
        unit: 'm',
      },
    ]) +
    renderPropertySection('端点坐标', 'line-point-line', [
      {
        key: 'POINT0.BLHA',
        value: [
          formatNumber(wire.startLat, 8),
          formatNumber(wire.startLng, 8),
          wire.startElev == null ? '—' : formatNumber(wire.startElev, 3),
          '—',
        ].join(','),
      },
      {
        key: 'POINT1.BLHA',
        value: [
          formatNumber(wire.endLat, 8),
          formatNumber(wire.endLng, 8),
          wire.endElev == null ? '—' : formatNumber(wire.endElev, 3),
          '—',
        ].join(','),
      },
    ]);
  const params =
    (node ? renderLineRawProperties(node, component) : '') +
    (node && state ? renderLineAttributeRecords(node, buildLineAttributeIndex(state)) : '') +
    '<div class="props-note">POINT0/1.MATRIX0 等长矩阵已归入技术字段；需要时展开“技术字段”。</div>';
  const relations = node
    ? renderLineRelationGroups(node) +
      (info.warnings.length
        ? relationSection('解析告警', [['说明', info.warnings.join('；')]])
        : '')
    : '';
  const source = node ? renderLineSourceRefs(node) : '';
  const generation = ++view.inspectorGeneration;
  showLineInspector(node ? nodeDisplayName(node) : '导线', { overview, params, relations, source });
  if (state && node) {
    void loadLineModSourcesForNode(state, node)
      .then((entries) => {
        if (generation !== view.inspectorGeneration || view.currentLineState !== state) return;
        for (const entry of entries) view.currentLineInspectorSourcePaths.add(entry.path);
        showLineInspector(
          nodeDisplayName(node),
          {
            overview,
            params: params + renderLineModSources(entries, { includeSourceLink: false }),
            relations,
            source: renderLineSourceRefs(node, entries),
          },
          activeInspectorTab(),
        );
        attachLineModelButton(view, node, entries, state, generation);
      })
      .catch(() => {
        /* 基础属性已可用，解析失败由来源按钮继续排查 */
      });
  }
}

/**
 * M4-B2：地图点击导线回调：显示导线属性面板并选中对应档距。
 *
 * 线路业务树的导线明细位于“档距”下，因此地图命中一条 WIRE 时，
 * 左侧选中的是该 WIRE 所属的档距行，而不是把原始 WIRE 节点铺到树根。
 */
function handleMapWireClick(view: LineViewResources, wire: WireSegment): void {
  if (view.disposed) return;
  showWireProperties(view, wire, view.currentLineState);
  propsDrawer.classList.remove('collapsed');
  const target = view.lineNavigationIndex
    ? resolveLineNavigationTarget(view.lineNavigationIndex, wire.nodeRef.path)
    : null;
  if (target && view.lineNavigationIndex) {
    const targetKey = revealLineNavigationTarget(view.lineNavigationIndex, target.key);
    if (targetKey) selectTreeRow(targetKey);
  }
}

// ---------------------------------------------------------------------------
// 地图视图生命周期管理
// ---------------------------------------------------------------------------

/** M4-B3A：读取最新悬链线审计 payload（供快捷键 Ctrl+Shift+C 调用） */
async function getLatestCatenaryAuditPayload(
  view: LineViewResources,
): Promise<LineCatenaryAuditExportPayload | null> {
  const context = view.latestCatenaryAuditContext;
  if (!context || view.latestCatenaryAuditPayload) return view.latestCatenaryAuditPayload;

  const { buildLineCatenaryAuditExportPayload } =
    await import('../features/powerline/diagnostics/lineCatenaryAuditExportService.js');
  if (context !== view.latestCatenaryAuditContext) return null;
  view.latestCatenaryAuditPayload ??= buildLineCatenaryAuditExportPayload(context);
  return view.latestCatenaryAuditPayload;
}

/**
 * 销毁当前地图视图。
 *
 * 调用时机（spec 六 清理要求）：
 * - 打开新 GIM 前
 * - 清空场景
 * - 切换到变电工程
 *
 * 幂等：handle 为空时直接返回。
 */
function destroyLineMapView(view: LineViewResources): void {
  if (view.disposed) return;
  if (view.currentLineState) projectViews.delete(view.currentLineState);
  view.disposed = true;
  view.scene?.destroy();
  view.scene = undefined;
  view.lineSearchHandle?.destroy();
  view.lineSearchHandle = null;
  view.removeBasemapSettingsListener?.();
  view.removeBasemapSettingsListener = null;
  view.basemapLayerContext = null;
  view.currentLineInspectorNode = null;
  view.currentLineInspectorSourcePaths.clear();
  view.lineNavigationHandle?.destroy();
  view.lineNavigationHandle = null;
  // 使仍在读取线路 MOD 的异步检查器结果失效，避免旧工程覆盖新工程面板。
  view.inspectorGeneration++;
  view.closeLineModel?.();
  view.closeLineModel = undefined;
  view.currentLineState = null;
  destroyLineMapResources(view);
  view.lineMapData = null;
  view.lineNavigationIndex = null;
  // 底图切换：清空引用 + 重置运行时底图模式
  view.currentShowMessage = null;
  resetRuntimeBasemapMode();
  // M4-B3A：清空悬链线审计 payload（避免变电工程 / 清空场景残留旧线路数据）
  view.latestCatenaryAuditPayload = null;
  view.latestCatenaryAuditContext = null;
  view.currentLineCatenaryEnabled = ENABLE_CATENARY;
  // M4-A2 Finalization：重置底图运行状态（避免下次打开工程时残留旧状态）
  resetBasemapStatus();
}

// ---------------------------------------------------------------------------
// Phase 4：地图→左侧树选中联动
// ---------------------------------------------------------------------------

/** 选中并滚动到指定业务树行键；未找到时静默返回。 */
function selectTreeRow(key: string): void {
  // 通过 dataset 精确比较，兼容业务键中的冒号、百分号和路径字符。
  const row = Array.from(document.querySelectorAll<HTMLElement>('.tree-row')).find(
    (candidate) => candidate.dataset.nodePath === key,
  );
  if (!row) return;
  // 清除旧的 selected
  selectNavigationRow(row);
  // 滚动到可见区域（smooth，避免突兀跳动）
  row.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

// ---------------------------------------------------------------------------
// 线路业务树 ↔ 地图联动
// ---------------------------------------------------------------------------

/** 收集业务投影子树中的塔位来源路径，去重后交给地图 fit bbox。 */
function collectNavigationTowerPaths(node: LineNavigationNode): string[] {
  const paths: string[] = [];
  const seen = new Set<string>();
  const walk = (current: LineNavigationNode): void => {
    const towerPath = current.tower?.nodeRef?.path;
    if (towerPath && !seen.has(towerPath)) {
      seen.add(towerPath);
      paths.push(towerPath);
    }
    for (const child of current.children) walk(child);
  };
  walk(node);
  return paths;
}

function nearestNavigationAncestor(
  view: LineViewResources,
  node: LineNavigationNode,
  kind: LineNavigationNode['kind'],
): LineNavigationNode | null {
  if (!view.lineNavigationIndex) return null;
  let key: string | undefined = node.key;
  const seen = new Set<string>();
  while (key && !seen.has(key)) {
    seen.add(key);
    const current = view.lineNavigationIndex.nodesByKey.get(key);
    if (!current) return null;
    if (current.kind === kind) return current;
    key = view.lineNavigationIndex.parentByKey.get(key);
  }
  return null;
}

function focusNavigationNode(view: LineViewResources, node: LineNavigationNode): void {
  if (!view.lineMapHandle || !view.lineMapData) return;

  if (node.kind === 'tower' && node.tower?.nodeRef?.path) {
    view.lineMapHandle.focusTowerByNodePath(node.tower.nodeRef.path);
    return;
  }

  // WIRE / 同塔连接 / 跨越物明细优先定位其所在档距或塔位。
  const span = node.kind === 'span' ? node : nearestNavigationAncestor(view, node, 'span');
  if (span?.span) {
    const endpointPaths = [
      span.span.startTower?.nodeRef?.path,
      span.span.endTower?.nodeRef?.path,
    ].filter((path): path is string => Boolean(path));
    if (endpointPaths.length > 0 && view.lineMapHandle.focusBboxByNodePaths(endpointPaths)) return;
  }
  const samePointTower = nearestNavigationAncestor(view, node, 'tower');
  if (samePointTower?.tower?.nodeRef?.path) {
    view.lineMapHandle.focusTowerByNodePath(samePointTower.tower.nodeRef.path);
    return;
  }

  const towerPaths = collectNavigationTowerPaths(node);
  if (towerPaths.length > 0) view.lineMapHandle.focusBboxByNodePaths(towerPaths);
}

/** 左侧业务树点击：显示来源属性/导线语义，并按业务层级定位地图。 */
function handleLineNavigationNode(view: LineViewResources, node: LineNavigationNode): void {
  if (view.disposed) return;
  if (node.kind === 'wire' && node.wire) {
    showWireProperties(view, node.wire, view.currentLineState);
  } else if (node.node) {
    // 右侧标题使用业务投影行（如“杆塔 01”），分类 TOWER/F4System
    // 仅在概览/副信息中展示，避免原始实体名抢占实例名称。
    showLineNodeProperties(view, node.node, view.currentLineState, node.label);
  } else {
    propsDrawerBody.innerHTML = `<div class="props-empty">${escapeHtml(node.label)}</div>`;
  }
  propsDrawer.classList.remove('collapsed');
  focusNavigationNode(view, node);
}

/**
 * 地图塔位点击回调：展示属性 + 同步选中左侧树行。
 *
 * Phase 4 规则：
 * 1. 右侧属性面板显示该 TowerMarker 的 nodeRef
 * 2. 左侧层级树中对应节点行加 selected
 * 3. 已渲染节点可滚动到可见区域；未渲染的懒加载节点不强求
 */
function handleMapTowerClick(view: LineViewResources, node: GimGraphNode): void {
  if (view.disposed) return;
  const target =
    view.lineNavigationIndex && node.path
      ? resolveLineNavigationTarget(view.lineNavigationIndex, node.path)
      : null;
  showLineNodeProperties(view, node, view.currentLineState, target?.label);
  propsDrawer.classList.remove('collapsed');
  if (view.lineNavigationIndex && node.path) {
    if (target) {
      const targetKey = revealLineNavigationTarget(view.lineNavigationIndex, target.key);
      if (targetKey) selectTreeRow(targetKey);
    }
  }
}

/**
 * 渲染线路工程面板（统一入口）。
 *
 * - 复用左侧层级树面板显示线路 CBM 树
 * - 文件设备面板显示文件摘要
 * - 主视口渲染线路地图（Canvas 2D）
 * - 点击节点/塔位只展示属性，不创建 ViewerRuntime
 */
export function renderLineProjectPanels(
  state: AppState,
  projection: LineProjectProjection,
  showMessage: (text: string) => void,
  options: LineRenderOptions = {},
): LineProjectViewHandle {
  const previous = projectViews.get(state);
  if (previous) destroyLineMapView(previous);
  else {
    removeStaleLineDom();
    resetRuntimeBasemapMode();
  }
  const view = new LineViewResources();
  view.currentLineState = state;
  projectViews.set(state, view);
  try {
    return mountLineProject(view, projection, showMessage, options);
  } catch (error) {
    destroyLineMapView(view);
    throw error;
  }
}

function mountLineMode(
  view: LineViewResources,
  projection: LineProjectProjection,
  options: LineRenderOptions,
) {
  const { mapData } = projection.map;
  if (options.model && mapData.towers.length) {
    view.scene = lineSwitch(
      container,
      options.model(container, projection, (id) => selectLineReportSource(view, id)),
      (active) => {
        container.classList.toggle('line-model-active', active);
        if (active) {
          view.closeLineModel?.();
          view.closeLineModel = undefined;
        }
        const preview = propsDrawerBody.querySelector<HTMLButtonElement>('[data-line-preview]');
        if (preview) preview.hidden = active;
      },
    );
  }
}

function mountLineProject(
  view: LineViewResources,
  projection: LineProjectProjection,
  showMessage: (text: string) => void,
  options: LineRenderOptions,
): LineProjectViewHandle {
  const perfSession = options.perfSession ?? perfCurrentSession();
  const catenaryEnabled = options.enableCatenary ?? ENABLE_CATENARY;
  const { graph, map: mapProjection, navigation } = projection;

  // 0. 线路工程只保留模型树与地图视口；隐藏变电专用的设备、图层和图纸 tab。
  showModelTabOnly();

  view.currentLineCatenaryEnabled = catenaryEnabled;
  view.mapFrameObserver = options.observeMapFrames;

  const handle = {
    destroy() {
      if (!view.disposed) destroyLineMapView(view);
    },
  };

  const { mapData } = mapProjection;
  view.lineMapData = mapData;
  view.lineNavigationIndex = navigation;

  renderLineNavigation(view, projection, perfSession);
  // 底图切换：保存 showMessage 引用，切换底图时给用户提示
  view.currentShowMessage = showMessage;

  // M4-B3A：只保存审计上下文；完整 report/sample 在 Ctrl+Shift+C 或显式
  // 导出时按需构建，避免首屏渲染关键路径执行全量审计。
  view.latestCatenaryAuditPayload = null;
  view.latestCatenaryAuditContext = { graph, mapData };
  debugLog(DEBUG_LINE_MAP, '[M4-B3] catenary renderer config', {
    enabled: catenaryEnabled,
    wireCount: mapData.wires.length,
  });

  // Phase 5：地图数据统计与未解析引用摘要（追加到文件设备面板）
  renderMapStats(mapData);

  mountLineCanvas(view, mapProjection, catenaryEnabled, perfSession);
  mountLineMode(view, projection, options);
  // 5. 隐藏空提示（线路工程使用地图视口，不需要 3D 空提示）
  if (emptyTipEl) emptyTipEl.style.display = 'none';

  // 6. 状态提示
  showMessage('线路工程已加载，当前为地图浏览模式');
  // 工程已可交互后，底图切换/瓦片提示不再拉起中央加载遮罩，只写底部状态栏。
  view.currentShowMessage = (text) => {
    void Promise.resolve(
      import('./shell/statusBar.js').then(({ setStatus }) => {
        if (!view.disposed) setStatus(text);
      }),
    ).catch(reportBackgroundError);
  };
  debugLog(DEBUG_LINE_MAP, '[GIM] 线路工程面板已渲染:', {
    type: graph.projectType,
    root: graph.root?.path || null,
    totalNodes: graph.stats.total,
    stats: graph.stats,
    map: {
      towers: mapData.stats.towerTotal,
      towersWithCoords: mapData.stats.towerWithBlha,
      wires: mapData.stats.wireTotal,
      crosses: mapData.stats.crossTotal,
      warnings: mapData.warnings.length,
    },
  });

  if (mapProjection.renderable) startOnlineBasemap(view, mapData, showMessage);
  return handle;
}

// ---------------------------------------------------------------------------
// 底图切换 UI
// ---------------------------------------------------------------------------

/** 判断是否为天地图模式 */

/** 获取底图模式的人类可读标签 */
function basemapModeLabel(mode: LineBasemapMode): string {
  switch (mode) {
    case 'osm-online':
      return 'OpenStreetMap';
    case 'tianditu-satellite':
      return '天地图卫星影像';
    case 'tianditu-terrain':
      return '天地图地形图';
    case 'tianditu-vector':
      return '天地图矢量图';
    case 'empty':
      return '空白底图';
    default:
      return mode;
  }
}

/**
 * 从 view.lineMapHandle 获取图层面板，并附加底图切换控件。
 *
 * 在以下时机调用：
 * - renderLineProjectPanels 创建 view.lineMapHandle 后（Canvas-only）
 * - MapLibre overlay 切换成功后（overlay handle 创建后）
 * - switchBasemap 中每次 handle 重建后
 *
 * 底图切换控件渲染为图层面板的子区域（"底图" 标题 + 按钮组），
 * 随 view.lineMapHandle.destroy() 自动移除（图层面板被 remove）。
 */
function attachBasemapSwitcher(view: LineViewResources, mapData: LineMapData): void {
  if (!view.lineMapHandle?.getLayerPanel) return;
  const layerPanel = view.lineMapHandle.getLayerPanel();
  if (!layerPanel) return;
  view.basemapLayerContext = { layerPanel, mapData };
  renderBasemapSwitcherIntoLayerPanel(view, layerPanel, mapData);
  if (!view.removeBasemapSettingsListener) {
    const onSettingsChanged = (event: Event) => {
      if (!view.basemapLayerContext) return;
      const detail = (event as CustomEvent<{ key?: string }>).detail;
      if (detail?.key && detail.key !== 'tianditu.apiKey') return;
      if (isTiandituMode(runtimeBasemapMode)) {
        const mode = isTiandituKeyAvailable() ? runtimeBasemapMode : 'osm-online';
        switchBasemap(view, mode, container, view.basemapLayerContext.mapData);
        return;
      }
      renderBasemapSwitcherIntoLayerPanel(
        view,
        view.basemapLayerContext.layerPanel,
        view.basemapLayerContext.mapData,
      );
      view.currentShowMessage?.(
        isTiandituKeyAvailable()
          ? '天地图 API Key 已生效，卫星/地形/矢量图层可用'
          : '天地图 API Key 已清除',
      );
    };
    window.addEventListener('gim:settings-changed', onSettingsChanged);
    view.removeBasemapSettingsListener = () =>
      window.removeEventListener('gim:settings-changed', onSettingsChanged);
  }
}

/**
 * 在图层面板内渲染底图切换区域（作为 "底图" 子区域）。
 *
 * - 位于图层 checkbox 下方，带分隔线和标题
 * - 四选一切换：OSM / 天地图卫星 / 天地图地形 / 天地图矢量
 * - 当前模式按钮高亮
 * - 点击切换：更新 runtimeBasemapMode + 销毁当前 probe + 重建 probe
 * - 天地图模式在 key 未配置时禁用按钮
 * - 随图层面板 destroy 自动移除
 *
 * @param layerPanel 图层面板 DOM 元素
 * @param mapData 当前线路地图数据（用于切换时复用）
 */

function renderBasemapSwitcherIntoLayerPanel(
  view: LineViewResources,
  layerPanel: HTMLElement,
  mapData: LineMapData,
): void {
  renderBasemapControls(layerPanel, mapData, runtimeBasemapMode, (mode, container, data) =>
    switchBasemap(view, mode, container, data),
  );
}

/**
 * 切换底图模式：更新 runtimeBasemapMode + 销毁旧 probe + 重建 probe + overlay。
 *
 * 复用 renderLineProjectPanels 的 probe 创建逻辑（异步、代次守卫、fallback 回退）。
 * 切换期间 mapData 不变（仅底图变化，线路要素不变）。
 *
 * @param newMode 新底图模式
 * @param container 地图容器
 * @param mapData 当前线路地图数据
 */
function switchBasemap(
  view: LineViewResources,
  newMode: LineBasemapMode,
  container: HTMLElement,
  mapData: LineMapData,
): void {
  setRuntimeBasemapMode(newMode);

  // 销毁旧 probe + 旧 overlay（图层面板 + 底图切换控件随之移除）
  view.mapGeneration++;
  for (const fn of view.maplibreInteractionCleanup) {
    try {
      fn();
    } catch {
      /* ignore */
    }
  }
  view.maplibreInteractionCleanup = [];
  if (view.lineMapHandle) {
    view.lineMapHandle.destroy();
    view.lineMapHandle = null;
  }
  if (view.maplibreProbeHandle) {
    view.maplibreProbeHandle.destroy();
    view.maplibreProbeHandle = null;
  }

  // 重新渲染 Canvas-only（先恢复交互，再异步切换到 overlay）
  view.lineMapHandle = renderLineMap(
    mapData,
    container,
    (node) => handleMapTowerClick(view, node),
    {
      onWireClick: (wire) => handleMapWireClick(view, wire),
      enableCatenary: view.currentLineCatenaryEnabled,
      perfSession: perfCurrentSession(),
    },
  );
  // Canvas-only handle 创建后，附加底图切换控件到新的图层面板
  attachBasemapSwitcher(view, mapData);
  setBasemapStatus('canvas-only', {
    mode: runtimeBasemapMode,
    maplibreEnabled: false,
  });

  const myGen = view.mapGeneration;
  const creation = (view.mapCreationController = new AbortController());
  void attachOnlineMap(
    view,
    container,
    mapData,
    newMode,
    myGen,
    creation,
    view.currentShowMessage,
  ).catch(reportBackgroundError);
}

async function attachOnlineMap(
  view: LineViewResources,
  container: HTMLElement,
  mapData: LineMapData,
  mode: LineBasemapMode,
  generation: number,
  creation: AbortController,
  notify: ((message: string) => void) | null,
) {
  const current = () => !creation.signal.aborted && generation === view.mapGeneration;
  let tileError = false;
  const unavailable = (reason: unknown, enabled: boolean) => {
    if (!current()) return;
    setBasemapStatus(
      isTiandituMode(mode) ? 'tianditu-unavailable-fallback' : 'osm-unavailable-fallback',
      {
        mode,
        maplibreEnabled: enabled,
        fallbackReason: reason instanceof Error ? reason.message : String(reason),
      },
    );
    notify?.(
      basemapModeLabel(mode) +
        (enabled ? '部分瓦片加载失败，地图仍可平移/缩放重试' : '不可用，已使用 Canvas 地图'),
    );
  };
  try {
    const { createMapLibreProbe } = await import('./lineMapBaseLayer.js');
    if (!current()) return;
    const { minLng, minLat, maxLng, maxLat } = mapData.bbox;
    const probe = await createMapLibreProbe(container, {
      signal: creation.signal,
      initialBounds: [minLng, minLat, maxLng, maxLat],
      basemapMode: mode,
      onBasemapUnavailable: (reason) => {
        if (!tileError) {
          tileError = true;
          unavailable(reason, true);
        }
      },
      onMapCreated: view.mapFrameObserver,
    });
    if (!current()) {
      probe.destroy();
      return;
    }
    view.maplibreProbeHandle = probe;
    mountOnlineOverlay(view, probe, mapData, container);
    if (!tileError) setBasemapStatus(basemapStatusFromMode(mode), { mode, maplibreEnabled: true });
  } catch (error) {
    if (!current()) return;
    view.maplibreProbeHandle?.destroy();
    view.maplibreProbeHandle = null;
    view.lineMapHandle?.destroy();
    view.lineMapHandle = renderLineMap(
      mapData,
      container,
      (node) => handleMapTowerClick(view, node),
      {
        onWireClick: (wire) => handleMapWireClick(view, wire),
        enableCatenary: view.currentLineCatenaryEnabled,
        perfSession: perfCurrentSession(),
      },
    );
    attachBasemapSwitcher(view, mapData);
    unavailable(error, false);
  }
}

function renderLineNavigation(
  view: LineViewResources,
  projection: LineProjectProjection,
  perfSession: ReturnType<typeof perfCurrentSession>,
) {
  const {
    graph,
    map: { mapData },
    searchItems,
  } = projection;
  // 2. 左侧树只渲染线路业务投影，不再把 F1/F2/F3/F4 和设备原始节点直接铺开。
  const endNavigationDom = perfBegin('线路导航树 DOM 渲染', undefined, perfSession);
  cbmTreePanel.innerHTML = '';
  if (!view.lineNavigationIndex) {
    cbmTreePanel.innerHTML = '<div class="props-empty">线路工程未找到 CBM 层级树</div>';
  } else {
    view.lineNavigationHandle = renderLineNavigationTree(
      view.lineNavigationIndex,
      cbmTreePanel,
      (node) => handleLineNavigationNode(view, node),
    );
  }
  endNavigationDom(undefined, {
    nodes: view.lineNavigationIndex?.nodesByKey.size ?? 0,
  });

  // 3. 文件设备面板摘要（tab 已隐藏，但内容仍渲染以备后续展示）
  const endSummaryDom = perfBegin('线路摘要与搜索 DOM', undefined, perfSession);
  renderLineFileSummary(graph);

  // 4. 模型面板（清空占位，不显示 IFC 提示）
  renderLineModelPanel();

  // 5. 主视口：渲染线路地图（隐藏变电 Three canvas，避免透明瓦片透出网格）
  setStationCanvasVisible(false);

  // 共性 UI 契约：状态栏右侧工程统计（docs/desktop/spec.md）
  setStatusRight(
    `${mapData.stats.towerTotal} 杆塔 · ${mapData.wires.length} 导线段 · ${mapData.crosses.length} 跨越物`,
  );

  // 搜索框：索引只包含线路/区段/耐张段/塔位/档距/导线/跨越物业务行，
  // 命中后展开祖先链并复用树点击的属性和地图联动。
  if (view.lineNavigationIndex) {
    view.lineSearchHandle = renderSearchBox(cbmTreePanel, searchItems, (key) => {
      if (!view.lineNavigationIndex) return;
      const target = resolveLineNavigationTarget(view.lineNavigationIndex, key);
      if (!target) return;
      const targetKey = revealLineNavigationTarget(view.lineNavigationIndex, target.key);
      if (!targetKey) return;
      selectTreeRow(targetKey);
      handleLineNavigationNode(view, target);
    });
  }
  endSummaryDom(undefined, {
    searchItems: searchItems.length,
  });
}
function mountLineCanvas(
  view: LineViewResources,
  mapProjection: LineProjectProjection['map'],
  catenaryEnabled: boolean,
  perfSession: ReturnType<typeof perfCurrentSession>,
) {
  const { mapData } = mapProjection;
  const endCanvasMap = perfBegin('线路 Canvas 地图绘制', undefined, perfSession);
  if (mapProjection.renderable) {
    // 地图点击塔位走 handleMapTowerClick：显示属性 + 选中左侧树行
    // M4-B2：onWireClick 处理导线点击（命中导线且未命中塔位时触发）
    view.lineMapHandle = renderLineMap(
      mapData,
      container,
      (node) => handleMapTowerClick(view, node),
      {
        onWireClick: (wire) => handleMapWireClick(view, wire),
        enableCatenary: catenaryEnabled,
        perfSession,
      },
    );
  } else {
    // 塔位坐标缺失：在视口中央显示提示，不抛异常
    const tip = document.createElement('div');
    tip.style.position = 'absolute';
    tip.style.inset = '0';
    tip.style.display = 'flex';
    tip.style.alignItems = 'center';
    tip.style.justifyContent = 'center';
    tip.style.color = '#888';
    tip.style.fontSize = '14px';
    tip.style.pointerEvents = 'none';
    tip.textContent = `未提取到可定位塔位（塔位 ${mapData.stats.towerTotal}，有坐标 ${mapData.stats.towerWithBlha}）`;
    container.appendChild(tip);
    // 临时 handle：destroy 时移除该提示节点
    view.lineMapHandle = {
      fit() {
        /* 无地图可 fit */
      },
      destroy() {
        if (tip.parentNode === container) container.removeChild(tip);
      },
      focusTowerByNodePath() {
        return false;
      },
      focusBboxByNodePaths() {
        return false;
      },
    };
  }
  endCanvasMap(undefined, {
    towers: mapData.towers.length,
    wires: mapData.wires.length,
    crosses: mapData.crosses.length,
    catenary: catenaryEnabled,
    valid: mapProjection.renderable,
  });
  // M4-A2 Finalization：先报告 Canvas-only 状态
  // - 主视口先以 Canvas-only 形式就绪
  // - 后续 MapLibre overlay 成功时状态会被更新为对应在线 raster 状态
  // - 在线 raster 失败回退时状态会被更新为 '*-unavailable-fallback'
  setBasemapStatus('canvas-only', {
    mode: runtimeBasemapMode,
    maplibreEnabled: false,
  });
}
function startOnlineBasemap(
  view: LineViewResources,
  mapData: LineMapData,
  showMessage: (text: string) => void,
) {
  debugLog(DEBUG_LINE_MAP, '[MapLibre overlay] basemap mode:', runtimeBasemapMode);
  const myGen = ++view.mapGeneration;
  const creation = (view.mapCreationController = new AbortController());
  void attachOnlineMap(
    view,
    container,
    mapData,
    runtimeBasemapMode,
    myGen,
    creation,
    showMessage,
  ).catch(reportBackgroundError);
}

export function selectReportSource(state: AppState, path: string | undefined): boolean {
  const view = projectViews.get(state);
  return !!view && selectLineReportSource(view, path);
}
export function followPropertyReference(state: AppState, detail: PropertyReferenceDetail): boolean {
  const view = projectViews.get(state);
  return !!view && handleLinePropertyReference(view, detail);
}
export function catenaryAudit(state: AppState) {
  const view = projectViews.get(state);
  return view ? getLatestCatenaryAuditPayload(view) : Promise.resolve(null);
}

function mountOnlineOverlay(
  view: LineViewResources,
  probe: LineMapBaseLayerHandle,
  mapData: LineMapData,
  container: HTMLElement,
) {
  const map = probe.getMap();
  if (!map) throw Error('MapLibre map 实例为 null');
  const projection: LineMapProjection = {
    ...createMapLibreProjection(map),
    fitBounds(bbox: GeoBBox) {
      probe.fitBounds([bbox.minLng, bbox.minLat, bbox.maxLng, bbox.maxLat]);
    },
  };
  view.lineMapHandle?.destroy();
  let redraw: ((phase?: LineMapRenderPhase) => void) | undefined;
  view.lineMapHandle = renderLineMap(
    mapData,
    container,
    (node) => handleMapTowerClick(view, node),
    {
      projection,
      onRequestRedraw: (draw) => {
        redraw = draw;
      },
      onWireClick: (wire) => handleMapWireClick(view, wire),
      enableCatenary: view.currentLineCatenaryEnabled,
      perfSession: perfCurrentSession(),
    },
  );
  view.maplibreInteractionCleanup.push(
    probe.onViewChange((kind) => {
      redraw?.('interactive');
      if (kind === 'resize') redraw?.('settled');
    }),
    probe.onViewSettled(() => redraw?.('settled')),
    probe.onPointerMove((p) => view.lineMapHandle?.handlePointerMove?.(p.x, p.y)),
    probe.onPointerClick((p) => view.lineMapHandle?.handlePointerClick?.(p.x, p.y)),
    probe.onPointerLeave(() => view.lineMapHandle?.handlePointerLeave?.()),
  );
  attachBasemapSwitcher(view, mapData);
}

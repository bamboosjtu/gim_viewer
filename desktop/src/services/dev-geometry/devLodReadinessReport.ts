import type { DevLodReadiness } from './devLodReadiness.js';
import type { createDevLodDiagnostics } from './devLodDiagnostics.js';
import { perfMark, perfMarkProductMoment, type PerfSession } from '../../utils/perfTimings.js';

type Diagnostics = ReturnType<typeof createDevLodDiagnostics>;
type Counters = DevLodReadiness['readinessCounters'];

function markViewReadiness(
  diagnostics: Diagnostics,
  counters: Counters,
  ready: boolean,
  nextViewSettled: boolean,
  perf: PerfSession,
) {
  const { visible, shown, failed } = counters;
  if (ready && !diagnostics.currentViewReady) {
    perfMark(
      'DEV current view ready',
      {
        shown,
        requested: visible,
        compiled: [...diagnostics.compiled],
        hits: [...diagnostics.lodHits],
        failed,
      },
      perf,
    );
    perfMarkProductMoment(
      'devCurrentViewReady',
      {
        path: 'device-lod',
        shown,
        requested: visible,
        compiled: [...diagnostics.compiled],
        lodHits: [...diagnostics.lodHits],
        failed,
        catalogReady: diagnostics.catalogReady,
      },
      perf,
    );
  }
  if (nextViewSettled && !diagnostics.currentViewSettled) {
    perfMarkProductMoment(
      'devCurrentViewSettled',
      {
        path: 'device-lod',
        shown,
        requested: visible,
        failed,
        catalogReady: diagnostics.catalogReady,
      },
      perf,
    );
  }
}

function markStationReadiness(
  diagnostics: Diagnostics,
  counters: Counters,
  nextBaseSettled: boolean,
  nextAllReady: boolean,
  measureGeometryTracks: boolean,
  perf: PerfSession,
) {
  const { total, shown, empty, unsupported, partial, failed } = counters;
  if (nextBaseSettled && !diagnostics.baseRepresentationsSettled) {
    if (total > 0 && measureGeometryTracks)
      perfMarkProductMoment('devBaseSettled', { total, shown, empty, unsupported, failed }, perf);
    perfMarkProductMoment(
      'devBaseRepresentationsSettled',
      {
        path: 'device-lod',
        occurrences: total,
        shown,
        empty,
        unsupported,
        failed,
        compiled: [...diagnostics.compiled],
        lodHits: [...diagnostics.lodHits],
        templateParses: diagnostics.templateParses,
      },
      perf,
    );
    if (failed === 0)
      perfMarkProductMoment(
        'devGeometryReady',
        { path: 'device-lod', occurrences: total, shown, empty, unsupported, failed },
        perf,
      );
  }
  if (nextAllReady && !diagnostics.allStationReady) {
    perfMarkProductMoment(
      'devAllStationReady',
      { path: 'device-lod', occurrences: total, shown, partial, failed },
      perf,
    );
    perfMark('DEV all station ready', { total, shown, partial, failed }, perf);
  }
}

export function publishReadinessStatus(
  diagnostics: Diagnostics,
  counters: Counters,
  status: (text: string, detail?: string) => void,
) {
  const { total, finished, viewPending } = counters;
  const { readinessBlockers: blockers } = diagnostics;
  const active = diagnostics.activeDevices.join('、');
  const phase = viewPhase(diagnostics, total, viewPending);
  const background =
    diagnostics.currentViewSettled && !diagnostics.baseRepresentationsSettled
      ? ' · 后台补充基础表示'
      : '';
  const cacheTail =
    diagnostics.baseRepresentationsSettled && diagnostics.cacheWritePendingCount > 0
      ? ` · 几何已显示，缓存写入中 ${diagnostics.cacheWritePendingCount}`
      : '';
  const cold = diagnostics.compiled,
    warm = diagnostics.lodHits;
  const failedCount = diagnostics.failedOccurrences;
  const cacheProblems =
    diagnostics.lodReadErrors.reduce((a, b) => a + b, 0) +
    diagnostics.lodInvalid.reduce((a, b) => a + b, 0) +
    diagnostics.artifactWriteFailures;
  status(
    `几何实例已处理 ${finished}/${total} · 已显示 ${diagnostics.readyOccurrences} · 冷编译 L0 ${cold[0]}/L1 ${cold[1]}/L2 ${cold[2]} · 缓存命中 L0 ${warm[0]}/L1 ${warm[1]}/L2 ${warm[2]}${failedCount ? ` · 失败 ${failedCount}` : ''} · ${phase}${background}${cacheTail}${diagnostics.sourcePlacementWarnings ? ` · 来源位置待确认 ${diagnostics.sourcePlacementWarnings}` : ''}`,
    `LOD缓存 miss ${diagnostics.cacheMisses} · read-error ${diagnostics.cacheReadErrorCount} · invalid ${diagnostics.cacheInvalidCount} · 写入失败 ${diagnostics.artifactWriteFailures}` +
      ` · 目录 ${diagnostics.directoryCompleted}/${total}${diagnostics.catalogReady ? '（就绪）' : '（进行中）'}` +
      ` · 批读 ${diagnostics.cacheReadBatches} 批/${diagnostics.cacheReadEntries} 条（defer ${diagnostics.cacheReadDeferred}）` +
      ` · 淘汰 ${diagnostics.templateEvictions} · 部分表示 ${diagnostics.partialOccurrences}` +
      `${cacheProblems ? ` · 缓存问题 ${cacheProblems}` : ''}` +
      `${blockers.length ? ` · ${blockers.join(' · ')}` : ''}${active ? ` · ${active}` : ''}` +
      `${diagnostics.memoryPressure !== 'unknown' ? ` · JS内存 ${diagnostics.memoryPressure}` : ''}` +
      `${diagnostics.backgroundPaused ? ' · 已暂停后台细化' : ''}`,
  );
}

function viewPhase(diagnostics: Diagnostics, total: number, viewPending: number) {
  return !diagnostics.catalogReady
    ? `设备范围索引准备中 ${diagnostics.directoryCompleted}/${total}`
    : diagnostics.currentViewSettled
      ? diagnostics.currentViewReady
        ? diagnostics.baseRepresentationsSettled
          ? '当前视图已完成 · 工程可浏览 · 基础表示已完成'
          : '当前视图已完成 · 工程可浏览'
        : '当前视图已完成，部分实例失败 · 工程可浏览'
      : `当前视图准备中${viewPending ? ` ${viewPending}` : ''}`;
}

/** Emit transition markers against the previous state before publishing the next snapshot. */
export function publishReadinessTransition(
  diagnostics: Diagnostics,
  counters: Counters,
  stable: boolean,
  measureGeometryTracks: boolean,
  perf: PerfSession,
) {
  const { total, visible, shown, empty, unsupported, partial, failed } = counters;
  const viewSettled = counters.viewSettled === total;
  const viewReady = counters.viewReady === total;
  const baseSettled = counters.baseSettled === total;
  const baseReady = counters.baseReady === total;
  const allReady = counters.allReady === total;
  const ready = stable && viewReady && failed === 0 && (visible > 0 || diagnostics.catalogReady);
  const nextViewSettled = stable && diagnostics.catalogReady && viewSettled;
  markViewReadiness(diagnostics, counters, ready, nextViewSettled, perf);
  const nextBaseSettled = diagnostics.anchorReady && diagnostics.catalogReady && baseSettled;
  const startAutomaticDetail = nextBaseSettled && !diagnostics.baseRepresentationsSettled;
  const nextAllReady = diagnostics.anchorReady && diagnostics.catalogReady && baseReady && allReady;
  markStationReadiness(
    diagnostics,
    counters,
    nextBaseSettled,
    nextAllReady,
    measureGeometryTracks,
    perf,
  );
  Object.assign(diagnostics, {
    currentViewSettled: nextViewSettled,
    currentViewReady: ready,
    baseRepresentationsSettled: nextBaseSettled,
    baseRepresentationsReady: diagnostics.anchorReady && diagnostics.catalogReady && baseReady,
    allStationReady: nextAllReady,
    readyOccurrences: shown,
    emptyOccurrences: empty,
    unsupportedOccurrences: unsupported,
    partialOccurrences: partial,
    failedOccurrences: failed,
  });
  const browseState =
    !diagnostics.catalogReady || !diagnostics.currentViewSettled
      ? 'loading'
      : failed > 0
        ? 'partial'
        : nextBaseSettled
          ? 'base-settled'
          : 'browseable';
  diagnostics.browseState = browseState;
  return startAutomaticDetail;
}

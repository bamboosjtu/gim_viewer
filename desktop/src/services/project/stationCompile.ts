import type { AppState } from '../../app/state.js';
import type { SessionScope } from '../../shared/sessionScope.js';
import type { ScenePart, StationRequest } from '../../shared/stationScene.js';
import { stationColorMode } from '@gim/gim-primitives/geometry/stationPalette.js';
import { stationDemand, keepsSources, type ViewDemand } from './stationQuality.js';
import { Box3, Matrix4, Vector3 } from 'three';
import { deviceSlices, type DeviceSlice } from '../../geometry-compiler/station/deviceBatch.js';
import { createSourcePlacementMatrix } from '../dev-geometry/devGlbTemplateRuntime.js';
import { getIfcBufferForEntry } from './ifcGeometrySource.js';
import { peekViewerRuntime } from '../../viewer/viewerRuntime.js';

type Send = (request: StationRequest) => Promise<void>;

export function stationDirectory(state: AppState) {
  const runtime = state.deviceLodRuntime,
    d = runtime?.diagnostics ?? {};
  const counts: Record<string, number> = {};
  for (const k of [
    'occurrences',
    'uniqueDevSources',
    'shown',
    'partialOccurrences',
    'emptyOccurrences',
    'unsupportedOccurrences',
    'sourcePlacementWarnings',
  ])
    counts[k] = Number(d[k] ?? 0);
  const models = state.currentIfcEntries.map((e) => [e.modelId, e.path] as [string, string]);
  const base = runtime?.baseRepresentationEvidence?.() ?? [];
  if (base.length !== counts.shown) throw Error('设备来源凭据不完整');
  return {
    models,
    base,
    counts,
    diagnostics: state.geometryDiagnosticsByDevPath,
    anchor: state.projectSourceToViewerMatrix?.toArray() ?? [],
  };
}
export function placedParts(
  slices: readonly DeviceSlice[],
  root: string,
  transform: Matrix4,
  label?: string,
): ScenePart[] {
  const placement = { root };
  return slices.map(({ devPath, assemblyPath, referencePath, matrix, ...mesh }) => ({
    ...mesh,
    matrix: new Matrix4().fromArray(matrix).premultiply(transform).toArray(),
    source: { kind: 'dev', placement, devPath, assemblyPath, referencePath, label },
  }));
}
type Physical = import('../../gim/engineering/geometryOccurrences.js').SourceGeometryOccurrence;
function baseGroups(state: AppState, events: ReturnType<typeof stationDirectory>['base']) {
  const ids = new Set(events.map((e) => e.id));
  if (events.length !== ids.size) throw Error('重复的设备放置地址');
  const groups = new Map<string, Physical[]>();
  for (const entry of state.sourceGeometry.catalog?.occurrences ?? []) {
    if (!ids.delete(entry.id)) continue;
    const path = entry.devPath.replace(/\\/g, '/').replace(/^(?:\.\/)+/, '');
    let rows = groups.get(path);
    if (!rows) groups.set(path, (rows = []));
    rows.push(entry);
  }
  if (ids.size) throw Error('基础表示地址不一致');
  return new Map([...groups].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}
type Quality = { fine: boolean; levels: Map<string, 1 | 2>; failed: number; requested: number };
async function viewTemplate(
  state: AppState,
  scope: SessionScope,
  path: string,
  base: DeviceSlice[],
  need: ViewDemand,
  quality: Quality,
) {
  quality.requested += need.ids.size;
  try {
    const batch: DeviceSlice[] = [];
    await scope.read(() =>
      state.deviceLodRuntime!.useStationTemplate!(path, need.level, (g, status) => {
        if (status === 'complete') batch.push(...deviceSlices(g, path + '@view/' + need.level));
      }),
    );
    if (keepsSources(base, batch)) return batch;
  } catch (e) {
    if (!scope.isCurrent()) throw e;
  }
  quality.failed += need.ids.size;
  return;
}
export async function compileDevices(
  state: AppState,
  scope: SessionScope,
  send: Send,
  progress: (text: string) => void,
  quality: Quality = { fine: false, levels: new Map(), failed: 0, requested: 0 },
) {
  const runtime = state.deviceLodRuntime;
  if (!runtime) return 0;
  if (
    !runtime.useStationTemplate ||
    !runtime.diagnostics.baseRepresentationsSettled ||
    runtime.diagnostics.failedOccurrences
  )
    throw Error('缺少设备基础表示');
  const anchor = state.projectSourceToViewerMatrix?.clone();
  if (!anchor) throw Error('缺少工程坐标系');
  const evidence = runtime.baseRepresentationEvidence?.() ?? [];
  const groups = baseGroups(state, evidence);
  const demand = stationDemand(groups, evidence, anchor, quality.fine);
  let total = 0,
    roots = 0,
    bytes = 0,
    parts: ScenePart[] = [];
  const flush = async () => {
    if (!roots) return;
    progress('设备 ' + total + ' / ' + String(runtime.diagnostics.shown));
    await scope.read(() => send({ type: 'dev', parts, roots }));
    roots = 0;
    bytes = 0;
    parts = [];
  };
  for (const [path, rows] of groups) {
    const batch: DeviceSlice[] = [];
    await scope.read(() =>
      runtime.useStationTemplate!(path, 0, (g) => {
        for (const p of deviceSlices(g, path)) batch.push(p);
      }),
    );
    if (!batch.length) throw Error('缺少设备网格');
    const need = demand.get(path);
    const detail = need ? await viewTemplate(state, scope, path, batch, need, quality) : undefined;
    for (const row of rows) {
      const use = detail && need?.ids.has(row.id);
      if (use && need) quality.levels.set(row.id, need.level);
      const matrix = anchor.clone().multiply(createSourcePlacementMatrix(row.placementMatrix));
      for (const part of placedParts(use ? detail : batch, row.id, matrix, row.name)) {
        parts.push(part);
        bytes +=
          part.positions.byteLength +
          (part.normals?.byteLength ?? 0) +
          (part.indices?.byteLength ?? 0);
      }
      roots++;
      total++;
      if (roots >= 128 || bytes >= 4 * 1024 * 1024) await flush();
    }
  }
  await flush();
  if (total !== runtime.diagnostics.shown) throw Error('设备覆盖不完整');
  return total;
}
export async function compileIfc(
  state: AppState,
  scope: SessionScope,
  send: Send,
  progress: (text: string) => void,
) {
  const viewer = await peekViewerRuntime();
  if (!viewer || !scope.isCurrent()) throw Error('绘图区未就绪');
  const { ctx } = viewer,
    wasm = { ...ctx.ifcLoader.settings.wasm };
  const entries = state.currentIfcEntries
    .slice()
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const byPath = new Map([...state.ifc.regionalRuntimes.values()].map((r) => [r.sourcePath, r]));
  const reference = new Box3();
  for (const entry of entries) {
    const runtime = byPath.get(entry.path);
    if (!runtime) continue;
    const local = new Box3(),
      point = new Vector3();
    for (const o of runtime.index.objects) {
      local.expandByPoint(point.fromArray(o.bounds));
      local.expandByPoint(point.fromArray(o.bounds, 3));
    }
    reference.union(local.applyMatrix4(new Matrix4().fromArray(runtime.stationSceneMatrix())));
  }
  const referenceSpan = reference.getSize(new Vector3()).length();
  for (const [i, entry] of entries.entries()) {
    const source = byPath.get(entry.path);
    if (!source || state.ifc.attachmentDigests.size) throw Error('缺少 IFC 来源或含追加模型');
    progress('IFC ' + (i + 1) + ' / ' + entries.length);
    const bytes = await scope.read(() => getIfcBufferForEntry(entry, state, scope.session));
    if (!bytes) throw Error('IFC 数据缺失');
    const matrix = source.stationSceneMatrix();
    const labels = new Map<number, string>();
    for (const o of source.index.objects) if (o.name) labels.set(o.expressId, o.name);
    await scope.read(() =>
      send({
        type: 'ifc',
        modelId: source.modelId,
        openings: source.index.openingRelations,
        unitScale: source.index.unitScale,
        referenceSpan,
        labels,
        bytes,
        matrix,
        wasm,
        colors: stationColorMode(),
      }),
    );
  }
  return entries.length;
}

export async function publishStation(
  state: AppState,
  scope: SessionScope,
  send: Send,
  progress: (s: string) => void,
  key: import('../../shared/stationScene.js').SceneKey,
  ready: () => boolean,
) {
  const ifcFiles = await compileIfc(state, scope, send, progress);
  const quality: Quality = { fine: key.fine === true, levels: new Map(), failed: 0, requested: 0 };
  const devRoots = await compileDevices(state, scope, send, progress, quality);
  if (!ready() || !scope.isCurrent() || state.ifc.attachmentDigests.size)
    throw Error('工程状态已变更');
  progress('写入本地');
  const directory = stationDirectory(state);
  Object.assign(directory.counts, {
    viewRequested: quality.requested,
    viewFallback: quality.failed,
    viewL1: 0,
    viewL2: 0,
  });
  for (const lod of quality.levels.values()) directory.counts['viewL' + lod]++;
  await send({
    type: 'save',
    directory: { ...directory, viewLevels: quality.levels },
    key,
    devRoots,
    ifcFiles,
  });
}

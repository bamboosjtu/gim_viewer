import type { AppState } from '../../app/state.js';
import type { SessionScope } from '../../shared/sessionScope.js';
import type { ScenePart, StationRequest } from '../../shared/stationScene.js';
import { stationColorMode } from '@gim/gim-primitives/geometry/stationPalette.js';
import { Matrix4 } from 'three';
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
function baseGroups(state: AppState) {
  const events = state.deviceLodRuntime?.baseRepresentationEvidence?.() ?? [];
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
export async function compileDevices(
  state: AppState,
  scope: SessionScope,
  send: Send,
  progress: (text: string) => void,
) {
  const runtime = state.deviceLodRuntime;
  if (!runtime) return 0;
  if (
    !runtime.useBaseTemplate ||
    !runtime.diagnostics.baseRepresentationsSettled ||
    runtime.diagnostics.failedOccurrences
  )
    throw Error('缺少设备基础表示');
  const anchor = state.projectSourceToViewerMatrix?.clone();
  if (!anchor) throw Error('缺少工程坐标系');
  const groups = baseGroups(state);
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
      runtime.useBaseTemplate!(path, (g) => {
        for (const p of deviceSlices(g, path)) batch.push(p);
      }),
    );
    if (!batch.length) throw Error('缺少设备网格');
    for (const row of rows) {
      const matrix = anchor.clone().multiply(createSourcePlacementMatrix(row.placementMatrix));
      for (const part of placedParts(batch, row.id, matrix, row.name)) {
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
  const devRoots = await compileDevices(state, scope, send, progress);
  if (!ready() || !scope.isCurrent() || state.ifc.attachmentDigests.size)
    throw Error('工程状态已变更');
  progress('写入本地');
  await send({ type: 'save', directory: stationDirectory(state), key, devRoots, ifcFiles });
}

import type { AppState } from '../../app/state.js';
import type { SessionScope } from '../../shared/sessionScope.js';
import type { ScenePart, StationRequest } from '../../shared/stationScene.js';
import { StationFrameChanged, tinyVoids, type SceneKey } from '../../shared/stationScene.js';
import { stationColorMode } from '@gim/gim-primitives/geometry/stationPalette.js';
import { stationDemand, keepsSources, type ViewDemand } from './stationQuality.js';
import { Box3, Matrix4, Vector3 } from 'three';
import { deviceSlices, type DeviceSlice } from '../../geometry-compiler/station/deviceBatch.js';
import { createSourcePlacementMatrix } from '../dev-geometry/devGlbTemplateRuntime.js';
import { getIfcBufferForEntry } from './ifcGeometrySource.js';
import { peekViewerRuntime } from '../../viewer/viewerRuntime.js';
import { isRegionalConnectionObject } from '../../shared/ifcConnectionEvidence.js';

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
  counts.connectionObjects = state.substationConnectionPreview?.diagnostics?.objects ?? 0;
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
  return slices.map((slice) => placeSlice(slice, placement, transform, label));
}
function placeSlice(
  { devPath, assemblyPath, referencePath, matrix, ...mesh }: DeviceSlice,
  placement: { root: string },
  transform: Matrix4,
  label?: string,
): ScenePart {
  return {
    ...mesh,
    matrix: new Matrix4().fromArray(matrix).premultiply(transform).toArray(),
    source: { kind: 'dev', placement, devPath, assemblyPath, referencePath, label },
  };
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
// Keep placements of each mesh together. Structured clone copies its buffers once
// per message, and the packer can instance it before evicting the prototype.
function deviceWriter(scope: SessionScope, send: Send) {
  let roots = 0,
    bytes = 0,
    parts: ScenePart[] = [];
  const flush = async () => {
    if (!parts.length) return;
    await scope.read(() => send({ type: 'dev', parts, roots }));
    roots = 0;
    bytes = 0;
    parts = [];
  };
  async function append(slices: DeviceSlice[], rows: Physical[], anchor: Matrix4) {
    for (let start = 0; start < rows.length; start += 128) {
      const instances = rows.slice(start, start + 128).map((row) => ({
        placement: { root: row.id },
        matrix: anchor.clone().multiply(createSourcePlacementMatrix(row.placementMatrix)),
        label: row.name,
      }));
      if (roots + instances.length > 128) await flush();
      for (const [i, slice] of slices.entries()) {
        const size =
          slice.positions.byteLength +
          (slice.normals?.byteLength ?? 0) +
          (slice.indices?.byteLength ?? 0);
        if (bytes + size > 4 * 1024 * 1024 || parts.length + instances.length > 4096) await flush();
        for (const { placement, matrix, label } of instances) {
          const part = placeSlice(slice, placement, matrix, label);
          if (instances.length > 1) part.sharedPlacement = true;
          parts.push(part);
        }
        bytes += size;
        if (i === 0) roots += instances.length;
      }
    }
  }
  return { append, flush };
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
  let total = 0;
  const writer = deviceWriter(scope, (msg) => {
    progress('设备 ' + total + ' / ' + String(runtime.diagnostics.shown));
    return send(msg);
  });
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
    total += rows.length;
    if (need && detail) {
      const refined = rows.filter((row) => need.ids.has(row.id));
      for (const row of refined) quality.levels.set(row.id, need.level);
      await writer.append(detail, refined, anchor);
      await writer.append(
        batch,
        rows.filter((row) => !need.ids.has(row.id)),
        anchor,
      );
    } else await writer.append(batch, rows, anchor);
  }
  await writer.flush();
  if (total !== runtime.diagnostics.shown) throw Error('设备覆盖不完整');
  return total;
}
type Regional = import('../../viewer/ifcRegionalRuntime.js').IfcRegionalRuntime;
type Entry = AppState['currentIfcEntries'][number];
type PreparedIfc = Map<string, { source: Regional; matrix: number[]; connections: number }>;

// The IFC queue commits models in order. Consume only new entries. An open
// iterator must not be advanced past its last entry until the queue is sealed.
class IfcBatch {
  private readonly reference = new Box3();
  // Retain at most one immutable source until the ordered queue publishes
  // its frame. The conversion worker transfers and edits its own buffer.
  private spare?: { modelId: string; path: string; bytes: Uint8Array };
  offer = (modelId: string, path: string, bytes: Uint8Array) => {
    const pressure = this.state.substationMemoryPressure;
    if (pressure === 'critical' || bytes.byteLength > 512 * 1024 * 1024) {
      this.spare = undefined;
      return;
    }
    if (!bytes.byteLength || !this.byId.has(modelId)) return;
    try {
      this.spare = { modelId, path, bytes: bytes.slice() };
    } catch {
      this.spare = undefined;
    }
  };
  read(entry: Entry, scope: SessionScope) {
    if (this.spare && this.spare.modelId === entry.modelId && this.spare.path === entry.path) {
      const bytes = this.spare.bytes;
      this.spare = undefined;
      return Promise.resolve(bytes);
    }
    return getIfcBufferForEntry(entry, this.state, scope.session);
  }
  private readonly byId: Map<string, Entry>;
  private readonly commits: IterableIterator<string>;
  private consumed = 0;
  private deferred: Entry[] = [];
  readonly prepared: PreparedIfc = new Map();
  constructor(private readonly state: AppState) {
    this.byId = new Map(state.currentIfcEntries.map((e) => [e.modelId, e]));
    // loadedModels fires from Fragments before the source index and its
    // coordinate frame exist. The regional registry is the commit point.
    this.commits = state.ifc.regionalRuntimes.keys();
  }

  private include(entry: Entry) {
    const source = this.state.ifc.regionalRuntimes.get(entry.modelId);
    if (!source || source.sourcePath !== entry.path) throw Error('缺少可核对的 IFC 来源');
    const local = new Box3(),
      point = new Vector3();
    for (const o of source.index.objects) {
      local.expandByPoint(point.fromArray(o.bounds));
      local.expandByPoint(point.fromArray(o.bounds, 3));
    }
    const matrix = source.stationSceneMatrix();
    if (!local.isEmpty()) this.reference.union(local.applyMatrix4(new Matrix4().fromArray(matrix)));
    return { source, matrix };
  }

  private readonly frames = new Map<string, { source: Regional; matrix: number[] }>();
  private incoming(final: boolean) {
    const fresh: Entry[] = [];
    if (final) {
      for (const e of this.byId.values()) if (!this.frames.has(e.modelId)) fresh.push(e);
    } else {
      while (this.consumed < this.state.ifc.regionalRuntimes.size) {
        const id = this.commits.next();
        if (id.done) throw Error('IFC 清单已变更');
        this.consumed++;
        const entry = this.byId.get(id.value);
        if (!entry) throw Error('IFC 来源已变更');
        fresh.push(entry);
      }
    }
    return fresh;
  }

  take(final: boolean) {
    const entries: Entry[] = [];
    for (const e of this.incoming(final)) {
      const frame = this.include(e);
      this.frames.set(e.modelId, frame);
      if (frame.source.index.openingRelations.length) this.deferred.push(e);
      else entries.push(e);
    }
    // A growing world box can only increase the span. Once the pixel
    // threshold is crossed, later sources cannot reverse this decision.
    const referenceSpan = this.reference.getSize(new Vector3()).length();
    if (!Number.isFinite(referenceSpan)) throw Error('IFC 场景范围无效');
    if (final || tinyVoids(referenceSpan, 1)) entries.push(...this.deferred.splice(0));
    if (final) {
      for (const { source, matrix } of this.frames.values()) {
        if (!source.stationSceneMatrix().every((v, i) => v === matrix[i]))
          throw new StationFrameChanged('IFC 来源或坐标已变更');
      }
    }
    return { entries, referenceSpan };
  }
}

function verifyPreparedIfc(state: AppState, prepared: PreparedIfc) {
  let connections = 0;
  for (const entry of state.currentIfcEntries) {
    const item = prepared.get(entry.modelId);
    if (
      !item ||
      item.source !== state.ifc.regionalRuntimes.get(entry.modelId) ||
      item.source.sourcePath !== entry.path ||
      !item.source.stationSceneMatrix().every((v, i) => v === item.matrix[i])
    )
      throw new StationFrameChanged('IFC 来源或坐标已变更');
    connections += item.connections;
  }
  if (
    prepared.size !== state.currentIfcEntries.length ||
    connections !== (state.substationConnectionPreview?.diagnostics?.objects ?? 0)
  )
    throw Error('IFC 来源清单或连接构件已变更');
}

async function compileIfc(
  state: AppState,
  scope: SessionScope,
  send: Send,
  progress: (text: string) => void,
  batch: IfcBatch,
  final: boolean,
) {
  const { entries, referenceSpan } = batch.take(final);
  if (!entries.length) return;
  const { prepared } = batch;
  const viewer = await peekViewerRuntime();
  if (!viewer || !scope.isCurrent()) throw Error('绘图区未就绪');
  const { ctx } = viewer,
    wasm = { ...ctx.ifcLoader.settings.wasm };
  entries.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const sources = state.ifc.regionalRuntimes;
  for (const entry of entries) {
    if (prepared.has(entry.modelId)) continue;
    const source = sources.get(entry.modelId);
    if (
      !source ||
      source.modelId !== entry.modelId ||
      source.sourcePath !== entry.path ||
      state.ifc.attachmentDigests.size
    )
      throw Error('缺少可核对的 IFC 来源或含追加模型');
    progress('IFC ' + (prepared.size + 1) + ' / ' + state.currentIfcEntries.length);
    const bytes = await scope.read(() => batch.read(entry, scope));
    if (!bytes) throw Error('IFC 数据缺失');
    const matrix = source.stationSceneMatrix();
    const labels = new Map<number, string>();
    const connections = new Set<number>();
    for (const o of source.index.objects) {
      if (o.name) labels.set(o.expressId, o.name);
      if (isRegionalConnectionObject(o)) connections.add(o.expressId);
    }
    await scope.read(() =>
      send({
        type: 'ifc',
        modelId: source.modelId,
        openings: source.index.openingRelations,
        unitScale: source.index.unitScale,
        referenceSpan,
        labels,
        connections,
        indexedObjects: source.index.objects.length,
        bytes,
        matrix,
        wasm,
        colors: stationColorMode(),
      }),
    );
    prepared.set(entry.modelId, { source, matrix, connections: connections.size });
  }
}

// The final IFC releases the first engineering tree projection. Avoid
// competing with that worker's startup for a large native file transfer.
// Yield only while an actual tree is loading and never depend on its success.
function projectionPriority(state: AppState) {
  let deadline: number | undefined;
  return () => {
    if (
      state.engineering?.treeStatus !== 'loading' ||
      !state.engineering.snapshot ||
      !state.currentIfcEntries.length ||
      state.ifc.regionalRuntimes.size !== state.currentIfcEntries.length
    )
      return false;
    const now = performance.now();
    deadline ??= now + 2000;
    return now < deadline;
  };
}

export function createStationCompiler(
  state: AppState,
  scope: SessionScope,
  send: Send,
  progress: (s: string) => void,
  key: SceneKey,
) {
  const ifc = new IfcBatch(state);
  const yieldToTree = projectionPriority(state);
  const quality: Quality = { fine: key.fine === true, levels: new Map(), failed: 0, requested: 0 };
  let dev:
    | {
        roots: number;
        runtime: AppState['deviceLodRuntime'];
        anchor?: number[];
        catalog: AppState['sourceGeometry']['catalog'];
      }
    | undefined;
  const advance = async (ready: () => boolean) => {
    if (!scope.isCurrent()) throw Error('工程已切换');
    const final = ready();
    if (yieldToTree()) return false;
    await compileIfc(state, scope, send, progress, ifc, final);
    if (!scope.isCurrent()) throw Error('工程已切换');
    const runtime = state.deviceLodRuntime,
      d = runtime?.diagnostics;
    if (
      !dev &&
      (final || (d?.baseRepresentationsSettled && !d.pending && !d.viewPendingOccurrences))
    ) {
      const anchor = state.projectSourceToViewerMatrix?.toArray(),
        catalog = state.sourceGeometry.catalog;
      const roots = await compileDevices(state, scope, send, progress, quality);
      dev = { roots, runtime, anchor, catalog };
    }
    if (!final || !dev) return false;
    if (
      !ready() ||
      !scope.isCurrent() ||
      state.ifc.attachmentDigests.size ||
      dev.runtime !== state.deviceLodRuntime ||
      dev.catalog !== state.sourceGeometry.catalog ||
      dev.anchor?.some((v, i) => v !== state.projectSourceToViewerMatrix?.elements[i]) ||
      dev.roots !== (runtime?.diagnostics.shown ?? 0)
    )
      throw new StationFrameChanged('工程状态已变更');
    verifyPreparedIfc(state, ifc.prepared);
    await saveStation(state, key, quality, dev.roots, ifc.prepared.size, send, progress);
    return true;
  };
  return Object.assign(advance, { offer: ifc.offer });
}

async function saveStation(
  state: AppState,
  key: SceneKey,
  quality: Quality,
  devRoots: number,
  ifcFiles: number,
  send: Send,
  progress: (s: string) => void,
) {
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

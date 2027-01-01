import type { AppState } from '../../app/state.js';
import type { SessionScope } from '../../shared/sessionScope.js';
import type { ScenePart, StationRequest } from '../../shared/stationScene.js';
import { stationColorMode } from '@gim/gim-primitives/geometry/stationPalette.js';
import type { Group, Mesh, Line, BufferAttribute, MeshStandardMaterial } from 'three';
import { getIfcBufferForEntry } from './ifcGeometrySource.js';
import { peekViewerRuntime } from '../../viewer/viewerRuntime.js';
import { devRepresentationHint } from '../../viewer/devRepresentationIdentity.js';
import { getEngineeringRepresentations } from '../engineering/engineeringRepresentationService.js';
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
export function deviceParts(
  root: Group,
  state: AppState,
  labels: Map<string, string>,
  placement: { root: string },
) {
  const parts: ScenePart[] = [];
  const index = getEngineeringRepresentations(state)?.index;
  root.updateWorldMatrix(true, true);
  root.traverse((o) => {
    const mesh = o as Mesh,
      line = o as unknown as Line;
    if (!mesh.isMesh && !line.isLine) return;
    const g = mesh.geometry;
    const m = state.selection.highlightedModState?.originalMaterials.get(mesh) ?? mesh.material;
    if (Array.isArray(m) || !('color' in m) || !g.attributes.position || 'isInstancedMesh' in o)
      throw Error('设备含不支持的渲染类型');
    const mat = m as MeshStandardMaterial;
    const a = g.attributes.position as BufferAttribute;
    const n = g.attributes.normal as BufferAttribute | undefined;
    if (
      'data' in a ||
      (n && 'data' in n) ||
      mat.map ||
      mat.vertexColors ||
      a.itemSize !== 3 ||
      !(a.array instanceof Float32Array)
    )
      throw Error('设备属性不支持快开');
    const indices = g.index?.array;
    if (
      indices &&
      !(
        indices instanceof Uint32Array ||
        indices instanceof Uint16Array ||
        indices instanceof Uint8Array
      )
    )
      throw Error('不支持的索引格式');
    const hint = devRepresentationHint(o, root);
    const owner = index?.resolveDev(placement.root, hint);
    const label = owner?.status === 'bound' ? labels.get(owner.ownerIds[0]) : undefined;
    parts.push({
      source: { kind: 'dev', placement, ...hint, label },
      template: g.uuid,
      positions: a.array,
      normals: n?.array as Float32Array | undefined,
      indices,
      matrix: o.matrixWorld.toArray(),
      color: [mat.color.r, mat.color.g, mat.color.b, mat.opacity],
      line: line.isLine
        ? o.type === 'LineSegments'
          ? 'pairs'
          : o.type === 'LineLoop'
            ? 'loop'
            : 'strip'
        : undefined,
    });
  });
  return parts;
}
export async function compileDevices(
  state: AppState,
  scope: SessionScope,
  send: Send,
  progress: (text: string) => void,
) {
  const runtime = state.deviceLodRuntime,
    roots: { root: string; group: Group }[] = [];
  const labels = new Map(state.engineering.snapshot?.entities.map((e) => [e.id, e.name]));
  runtime?.forEachLoadedRoot?.((root, group) => roots.push({ root, group }));
  if (
    runtime &&
    (!runtime.diagnostics.baseRepresentationsSettled ||
      runtime.diagnostics.failedOccurrences ||
      runtime.diagnostics.shown !== roots.length)
  )
    throw Error('设备基础表示未齐备');
  let i = 0;
  while (i < roots.length) {
    const start = i,
      parts: ScenePart[] = [];
    let bytes = 0;
    while (i < roots.length && i - start < 128 && bytes < 4 * 1024 * 1024) {
      const { root, group } = roots[i++];
      if (!group.parent) throw Error('设备层级已切换，请重试');
      for (const part of deviceParts(group, state, labels, { root })) {
        parts.push(part);
        bytes +=
          part.positions.byteLength +
          (part.normals?.byteLength ?? 0) +
          (part.indices?.byteLength ?? 0);
      }
    }
    progress('设备 ' + i + ' / ' + roots.length);
    await scope.read(() => send({ type: 'dev', parts, roots: i - start }));
  }
  return roots.length;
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
  const entries = state.currentIfcEntries.slice();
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
